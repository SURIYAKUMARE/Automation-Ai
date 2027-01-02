import { createAdminClient } from '@/lib/supabase/admin';
import { decryptToken, encryptToken } from '@/lib/security/encryption';
import { getPlatformAdapter } from '@/integrations';
import { PublishMediaItem, PublishResult } from '@/integrations/types';
import { signMedia } from '@/lib/publishing/media';
import { resolvePostMediaAssetIds } from '@/lib/publishing/campaign-media';
import { ensureInstagramCompliantImageUrl, transcodeVideoToMp4WithFFmpeg } from '@/lib/publishing/media-normalization';
import { captionLimits } from '@/lib/publishing/compatibility';
import { SocialPlatform } from '@/types';
import { instagramSubmission } from '@/lib/publishing/instagram-receipt';

type Database = ReturnType<typeof createAdminClient>;
export interface ClaimedJob {
  id: string;
  post_id: string;
  user_id: string;
  retry_count: number;
  max_retries: number;
  target_id?: string | null;
}

type Account = {
  id: string;
  user_id: string;
  platform: SocialPlatform;
  status: string;
  external_account_id: string;
  encrypted_access_token: string;
  encrypted_refresh_token?: string;
  token_expires_at?: string;
  metadata?: Record<string, unknown>;
  updated_at?: string;
};

export async function getAccountAccessToken(db: Database, account: Account, forceRefresh = false) {
  const refreshWindow = account.platform === 'instagram' && account.metadata?.apiHost === 'graph.instagram.com'
    ? 7 * 86_400_000 : 60_000;
  const isExpiringSoon = account.token_expires_at && Date.parse(account.token_expires_at) <= Date.now() + refreshWindow;
  const adapter = getPlatformAdapter(account.platform);
  if ((!forceRefresh && !isExpiringSoon) || !adapter.refreshAccessToken || !account.encrypted_refresh_token) {
    return forceRefresh ? '' : decryptToken(account.encrypted_access_token);
  }

  try {
    const refreshed = await adapter.refreshAccessToken(decryptToken(account.encrypted_refresh_token), account.metadata);
    if (!refreshed.accessToken) return forceRefresh ? '' : decryptToken(account.encrypted_access_token);
    const updates = {
      encrypted_access_token: encryptToken(refreshed.accessToken),
      encrypted_refresh_token: refreshed.refreshToken ? encryptToken(refreshed.refreshToken) : account.encrypted_refresh_token,
      token_expires_at: refreshed.expiresInSeconds ? new Date(Date.now() + refreshed.expiresInSeconds * 1000).toISOString() : null,
      updated_at: new Date().toISOString(),
    };
    const saved = await db.from('social_accounts').update(updates)
      .eq('id', account.id).eq('user_id', account.user_id).eq('status', 'active')
      .eq('encrypted_access_token', account.encrypted_access_token)
      .eq('encrypted_refresh_token', account.encrypted_refresh_token).select('id').maybeSingle();
    if (saved.error || !saved.data) {
      const current = await db.from('social_accounts').select('encrypted_access_token')
        .eq('id', account.id).eq('user_id', account.user_id).eq('status', 'active').maybeSingle();
      return current.data ? decryptToken(current.data.encrypted_access_token) : '';
    }
    Object.assign(account, updates);
    return refreshed.accessToken;
  } catch {
    console.warn('Provider token refresh failed', { platform: account.platform });
    return forceRefresh ? '' : decryptToken(account.encrypted_access_token);
  }
}

const eligible = ['draft', 'ready', 'approved', 'scheduled', 'pending_approval', 'failed', 'reauthorization_required'];

export async function dispatchCampaign(db: Database, ownerId: string, campaignId: string) {
  try {
    const { data, error } = await db.rpc('claim_campaign_publishing_job', {
      owner_id: ownerId, campaign_id: campaignId,
    });
    if (error) throw error;
    const job = data?.[0] as ClaimedJob | undefined;
    if (job) {
      const summary = await executePostPublishing(db, job);
      return { claimed: true as const, summary };
    }
    return { claimed: false as const };
  } catch (error) {
    // The worker handles queued jobs and reconciles interrupted dispatches.
    console.warn('Immediate publishing execution encountered an error:', error);
    return { claimed: false as const, error: error instanceof Error ? error.message : 'Publishing error' };
  }
}

type MediaAssetRow = {
  id: string;
  user_id: string;
  file_path: string;
  media_type: 'image' | 'video';
  mime_type: string;
  width?: number | null;
  height?: number | null;
};

type ResolvedMediaEntry = {
  asset: MediaAssetRow;
  url: string;
  mediaType: 'image' | 'video';
  mimeType: string;
};

export async function executePostPublishing(db: Database, job: ClaimedJob) {
  const { data: post, error } = await db.from('posts')
    .select('*, media:media_assets(*), variants:post_variants(*), targets:post_targets(*, account:social_accounts(*))')
    .eq('id', job.post_id).eq('user_id', job.user_id).single();
  if (error || !post) throw new Error('Could not load the queued post');

  const assetIds = await resolvePostMediaAssetIds(db, post);
  const singleJoinedMedia = (Array.isArray(post.media) ? post.media[0] : post.media) as MediaAssetRow | null | undefined;
  let orderedAssets: MediaAssetRow[] = [];

  if (assetIds.length === 1 && singleJoinedMedia?.id === assetIds[0] && singleJoinedMedia.user_id === job.user_id) {
    orderedAssets = [singleJoinedMedia];
  } else if (assetIds.length > 0) {
    const { data: assetsData } = await db.from('media_assets')
      .select('id, user_id, file_path, media_type, mime_type, width, height')
      .in('id', assetIds)
      .eq('user_id', job.user_id);
    const byId = new Map(((assetsData || []) as MediaAssetRow[]).map((item) => [item.id, item]));
    orderedAssets = assetIds.map((id) => byId.get(id)).filter((item): item is MediaAssetRow => Boolean(item));
  }

  const baseResolvedMedia: ResolvedMediaEntry[] = (await Promise.all(orderedAssets.map(async (asset) => {
    if (asset.user_id !== job.user_id || !asset.file_path) return null;
    const url = await signMedia(asset.file_path, job.user_id, 86400).catch(() => undefined);
    if (!url) return null;
    const mediaType: 'image' | 'video' =
      asset.media_type === 'video' || asset.mime_type?.startsWith('video/') ? 'video' : 'image';
    return {
      asset,
      url,
      mediaType,
      mimeType: asset.mime_type || (mediaType === 'video' ? 'video/mp4' : 'image/jpeg'),
    };
  }))).filter((entry): entry is ResolvedMediaEntry => Boolean(entry));

  const primaryMedia = baseResolvedMedia[0];
  const transcodedVideoPromises = new Map<string, Promise<ResolvedMediaEntry | null>>();
  const compliantImageUrlPromises = new Map<string, Promise<string>>();

  function getTranscodedVideo(entry: ResolvedMediaEntry): Promise<ResolvedMediaEntry | null> {
    const existing = transcodedVideoPromises.get(entry.asset.id);
    if (existing) return existing;
    const task = (async (): Promise<ResolvedMediaEntry | null> => {
      try {
        const downloaded = await db.storage.from('media-assets').download(entry.asset.file_path);
        if (downloaded.error || !downloaded.data) return null;
        const bytes = Buffer.from(await downloaded.data.arrayBuffer());
        const converted = await transcodeVideoToMp4WithFFmpeg(bytes);
        if (!converted) return null;
        const mp4Path = `${job.user_id}/mp4-${entry.asset.id}.mp4`;
        const uploaded = await db.storage.from('media-assets').upload(mp4Path, converted.videoBuffer, {
          contentType: 'video/mp4',
          upsert: true,
        });
        if (uploaded.error) return null;
        const signedMp4 = await signMedia(mp4Path, job.user_id, 86400).catch(() => undefined);
        if (!signedMp4) return null;
        return {
          asset: entry.asset,
          url: signedMp4,
          mediaType: 'video',
          mimeType: 'video/mp4',
        };
      } catch {
        return null;
      }
    })();
    transcodedVideoPromises.set(entry.asset.id, task);
    return task;
  }

  function getCompliantImageUrl(entry: ResolvedMediaEntry): Promise<string> {
    const existing = compliantImageUrlPromises.get(entry.asset.id);
    if (existing) return existing;
    const task = ensureInstagramCompliantImageUrl(db, job.user_id, entry.asset, entry.url);
    compliantImageUrlPromises.set(entry.asset.id, task);
    return task;
  }

  async function resolveMediaForPlatform(platform: SocialPlatform): Promise<PublishMediaItem[]> {
    if (baseResolvedMedia.length === 0) return [];

    // Transcode WebM (e.g. browser Canvas fallback videos) to H.264 MP4 when FFmpeg is installed
    const maybeTranscoded = await Promise.all(baseResolvedMedia.map(async (entry) => {
      const needsMp4Transcode = entry.mediaType === 'video' && (
        entry.mimeType === 'video/webm' ||
        (platform === 'linkedin' && entry.mimeType === 'video/quicktime')
      );
      if (!needsMp4Transcode) return entry;
      return (await getTranscodedVideo(entry)) || entry;
    }));

    if (platform === 'instagram') {
      return Promise.all(maybeTranscoded.map(async (entry) => {
        if (entry.mediaType !== 'image') {
          return { url: entry.url, type: entry.mediaType, mimeType: entry.mimeType };
        }
        const compliantUrl = await getCompliantImageUrl(entry);
        return {
          url: compliantUrl,
          type: 'image' as const,
          mimeType: compliantUrl === entry.url ? entry.mimeType : 'image/jpeg',
        };
      }));
    }

    if (platform === 'linkedin') {
      return Promise.all(maybeTranscoded.map(async (entry) => {
        if (entry.mediaType === 'image' && entry.mimeType === 'image/webp') {
          const convertedUrl = await getCompliantImageUrl(entry);
          return {
            url: convertedUrl,
            type: 'image' as const,
            mimeType: convertedUrl === entry.url ? entry.mimeType : 'image/jpeg',
          };
        }
        return { url: entry.url, type: entry.mediaType, mimeType: entry.mimeType };
      }));
    }

    return maybeTranscoded.map((entry) => ({
      url: entry.url,
      type: entry.mediaType,
      mimeType: entry.mimeType,
    }));
  }

  const targetStatuses = job.retry_count > 0 ? ['scheduled'] : eligible;
  const results = await Promise.all(post.targets.filter((target: { id: string; status: string; external_post_id?: string }) =>
    !target.external_post_id && targetStatuses.includes(target.status) && (!job.target_id || target.id === job.target_id))
    .map(async (target: { id: string; platform: SocialPlatform; account: Account | null }) => {
      try {
        const claimed = await db.from('post_targets').update({ status: 'publishing', updated_at: new Date().toISOString() })
          .eq('id', target.id).eq('post_id', post.id).is('external_post_id', null).in('status', eligible).select('id').maybeSingle();
        if (claimed.error) throw claimed.error;
        if (!claimed.data) return false;

        const platform = target.platform;
        const account = target.account;
        const variant = post.variants.filter((item: { platform: string }) => item.platform === platform)
          .sort((a: { version: number }, b: { version: number }) => b.version - a.version)[0];
        let result: PublishResult = { success: false, errorMessage: 'An approved platform caption is required.' };
        let ambiguous = false;
        let stagingFailure = false;
        let pendingInstagramReceipt: string | undefined;
        if (variant && variant.caption && (post.publishing_mode === 'automatic' || variant.is_approved)) {
          if (!account || account.user_id !== job.user_id || account.status !== 'active' || account.platform !== platform) {
            result = { success: false, errorCode: 'RECONNECT', errorMessage: 'Reconnect the destination account before retrying.' };
          } else {
            const [platformMediaItems, token] = await Promise.all([
              resolveMediaForPlatform(platform),
              getAccountAccessToken(db, account).catch(() => null),
            ]);
            const firstItem = platformMediaItems[0];
            const firstMediaUrl = firstItem?.url;
            const hasVideo = firstItem?.type === 'video' || firstItem?.mimeType?.startsWith('video/');

            if ((assetIds.length > 0 && platformMediaItems.length === 0) ||
                (platform === 'youtube' && !hasVideo) ||
                (platform === 'instagram' && platformMediaItems.length === 0)) {
              result = {
                success: false,
                errorMessage: platform === 'youtube'
                  ? 'YouTube requires a video file (use Convert Photos to Video first if posting images).'
                  : 'The required uploaded media is missing or unavailable.',
              };
            } else {
              if (!token) {
                result = { success: false, errorCode: 'RECONNECT', errorMessage: 'The connection expired. Reconnect the account and retry.' };
              } else {
                const tags = (variant.hashtags as string[] | null) ?? [];
                const existingTags = new Set((variant.caption.match(/#[\p{L}\p{M}\p{N}_]+/gu) || []).map((t: string) => t.toLowerCase()));
                const newTags = tags.map((tag) => (tag.startsWith('#') ? tag : '#' + tag))
                  .filter((tag) => !existingTags.has(tag.toLowerCase()));
                const maxLen = captionLimits[platform];
                const tagBlock = newTags.join(' ');
                const roomForCaption = tagBlock ? Math.max(10, maxLen - tagBlock.length - 2) : maxLen;
                const safeCaption = variant.caption.length > roomForCaption
                  ? variant.caption.slice(0, Math.max(1, roomForCaption - 3)).trimEnd() + '...'
                  : variant.caption;
                const text = [safeCaption, tagBlock].filter(Boolean).join('\n\n').slice(0, maxLen);
                const publishPayload = {
                  text,
                  title: variant.title || post.title,
                  youtubePrivacy: variant.youtube_privacy ?? undefined,
                  altText: variant.alt_text ?? undefined,
                  tags: platform === 'youtube' && variant.keywords?.length
                    ? Array.from(new Set([...variant.keywords, ...tags]))
                    : tags,
                  mediaUrl: firstMediaUrl,
                  mediaType: firstItem?.type,
                  mediaMimeType: firstItem?.mimeType,
                  mediaItems: platformMediaItems.length > 0 ? platformMediaItems : undefined,
                  accountId: account.external_account_id,
                  metadata: account.metadata,
                  onInstagramSubmit: platform === 'instagram' ? async (containerId: string) => {
                    // Reserve the Instagram container as a provisional provider receipt before the final POST.
                    const receipt = instagramSubmission(containerId, text);
                    const saved = await db.from('post_targets').update({ external_post_id: receipt, updated_at: new Date().toISOString() })
                      .eq('id', target.id).eq('post_id', post.id).eq('social_account_id', account.id).eq('status', 'publishing').select('id').maybeSingle();
                    if (saved.error || !saved.data) throw new Error('Could not save the Instagram submission before publishing.');
                    pendingInstagramReceipt = receipt;
                  } : undefined,
                };
                try {
                  result = await getPlatformAdapter(platform).publish({
                    ...publishPayload,
                    accessToken: token,
                  });
                  if (result.errorCode === 'RECONNECT' || result.errorCode?.endsWith('_401')) {
                    const refreshed = await getAccountAccessToken(db, account, true);
                    if (refreshed) {
                      result = await getPlatformAdapter(platform).publish({ ...publishPayload, accessToken: refreshed });
                    }
                  }

                  stagingFailure = Boolean(result.errorCode?.match(/^(?:IG_CONTAINER_FAILED_5\d\d|IG_CONTAINER_NOT_READY|YOUTUBE_INIT_FAILED_5\d\d|MEDIA_DOWNLOAD_FAILED|LINKEDIN_VIDEO_NOT_READY|LINKEDIN_VIDEO_(?:INIT|PART|FINALIZE|STATUS)_5\d\d)$/));
                  ambiguous = (!stagingFailure && Boolean(result.errorCode?.match(/(?:EXCEPTION|NETWORK_ERROR|_5\d\d)$/))) ||
                    Boolean(result.success && !result.externalPostId);
                } catch {
                  ambiguous = true;
                }
              }
            }
          }
        }
        const limited = Boolean(result.errorCode?.endsWith('_429'));
        const retryable = limited || stagingFailure;
        const reconnect = result.errorCode === 'RECONNECT' || result.errorCode?.endsWith('_401');
        const status = ambiguous || result.processing ? 'processing' : result.success ? 'published' : reconnect ? 'reauthorization_required' : 'failed';
        const message = platform === 'instagram' && ((pendingInstagramReceipt && ambiguous) || result.processing)
          ? 'Checking Instagram for the live post link. The submission is pending confirmation.' :
          ambiguous ? 'Provider outcome is unknown. Check the destination before posting again.' :
          result.processing ? 'YouTube accepted the upload and is still processing it.' :
          limited ? 'Provider rate limit reached.' :
          result.errorCode === 'IG_CONTAINER_NOT_READY' ? 'Instagram is still preparing the media. SocialSync will retry if attempts remain.' :
          stagingFailure ? 'Temporary failure while preparing the media.' :
          reconnect ? 'Reconnect the destination and retry.' :
          result.success ? null : (result.errorMessage || result.actionRequired || (result.errorCode
            ? 'Provider rejected this post (' + result.errorCode + '). Check permissions and media requirements.'
            : 'Provider rejected this post.'));
        const recorded = await db.rpc('record_publishing_result', {
          job: job.id, target_id: target.id, result: {
            status, error_code: result.errorCode, error_message: message, retryable,
            external_post_id: result.externalPostId || (ambiguous ? pendingInstagramReceipt : undefined), external_post_url: result.externalPostUrl,
          },
        });
        if (recorded.error) throw recorded.error;
        if (account?.updated_at && account.user_id === job.user_id && platform === 'instagram' && account.platform === platform && result.errorCode?.endsWith('_401')) {
          const { error } = await db.from('social_accounts').update({ status: 'error', updated_at: new Date().toISOString() })
            .eq('id', account.id).eq('user_id', job.user_id).eq('status', 'active')
            .eq('updated_at', account.updated_at);
          if (error) console.warn('Could not update Instagram connection status after authorization failure.');
        }
        return retryable;
      } catch (err) {
        console.error(`Error during platform publish for ${target.platform}:`, err);
        try {
          await db.rpc('record_publishing_result', {
            job: job.id, target_id: target.id, result: {
              status: 'failed', error_code: 'PUBLISH_EXCEPTION',
              error_message: err instanceof Error ? err.message : 'Platform publishing failed',
              retryable: false,
            },
          });
        } catch {}
        return false;
      }
    }));

  const retry = results.some(Boolean) && job.retry_count < job.max_retries;
  const nextRun = retry ? new Date(Date.now() + 60_000 * 2 ** job.retry_count).toISOString() : null;
  const finished = await db.rpc('finish_publishing_job', { job: job.id, next_run: nextRun });
  if (finished.error) throw finished.error;

  void primaryMedia;
  return { jobId: job.id, postId: job.post_id, retryAt: nextRun, status: finished.data };
}
