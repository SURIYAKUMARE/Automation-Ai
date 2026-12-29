import { createHash } from 'node:crypto';
import { after, NextRequest, NextResponse } from 'next/server';
import { authorizeAI } from '@/lib/ai/request';
import { generateSocialContent, MediaGroundingError } from '@/lib/ai/gemini';
import { stringToUuid } from '@/lib/auth/session';
import { createAdminClient } from '@/lib/supabase/admin';
import { isOwnedStoragePath, matchesMediaSignature, mediaSizeLimit } from '@/lib/publishing/media';
import { InvalidMediaError, MediaToolsError, prepareStoredMedia } from '@/lib/publishing/media-inspection';
import { postIdSchema, platformSchema } from '@/lib/publishing/campaign';
import { mediaCompatibilityError, captionLimits } from '@/lib/publishing/compatibility';
import { dispatchCampaign } from '@/lib/publishing/engine';
import { parseHashtagList, RATHINAM_DEFAULT_AUTO_TAGS } from '@/lib/branding/rathinam';

export const maxDuration = 180;

export async function POST(req: NextRequest) {
  const assetId = postIdSchema.safeParse((await req.json().catch(() => null))?.mediaAssetId);
  if (!assetId.success) return NextResponse.json({ error: 'Select an uploaded media asset' }, { status: 400 });
  const access = await authorizeAI(req);
  if (access.response) return access.response;
  const user = access.user;
  let stage = 'load settings';
  try {
    const db = createAdminClient();
    const [consent, stored] = await Promise.all([
      db.from('upload_automation').select('*').eq('user_id', user.id).maybeSingle(),
      db.from('media_assets').select('*').eq('user_id', user.id).eq('id', assetId.data).maybeSingle(),
    ]);
    if (consent.error || stored.error) throw new Error('Could not load upload publishing settings and media');
    const settings = consent.data;
    if (!settings?.enabled) return NextResponse.json({ error: 'Upload publishing has not been authorized' }, { status: 403 });
    const asset = stored.data;
    if (!asset || !isOwnedStoragePath(asset.file_path, user.id)) return NextResponse.json({ error: 'Uploaded media unavailable' }, { status: 404 });

    const campaignId = (mediaId: string) => stringToUuid('upload-publish:' + user.id + ':' + mediaId);
    const findPost = (id: string) => db.from('posts').select('id,status').eq('id', id).eq('user_id', user.id).maybeSingle();
    const dispatch = (post: { id: string; status: string }) => {
      if (post.status === 'approved') after(async () => { await dispatchCampaign(db, user.id, post.id); });
    };
    const prior = await findPost(campaignId(asset.id));
    if (prior.error) throw prior.error;
    if (prior.data) {
      dispatch(prior.data);
      return NextResponse.json({ success: true, post: prior.data, duplicate: true });
    }

    const { data: accounts, error: accountError } = await db.from('social_accounts').select('id,platform')
      .eq('user_id', user.id).eq('status', 'active').in('id', settings.account_ids);
    if (accountError) throw accountError;

    if (!accounts || accounts.length !== settings.account_ids.length) {
      return NextResponse.json({ error: 'One or more authorized upload destinations are disconnected' }, { status: 409 });
    }
    const platforms = [...new Set(accounts.map((account) => platformSchema.parse(account.platform)))];
    for (const platform of platforms) {
      const reason = mediaCompatibilityError(platform, asset);
      if (reason) return NextResponse.json({ error: reason + ' No destinations were queued.' }, { status: 422 });
    }

    stage = 'read uploaded media';
    const { data: file, error } = await db.storage.from('media-assets')
      .download(asset.file_path, {}, { signal: AbortSignal.timeout(25_000) });
    if (error || !file || !file.size || file.size > mediaSizeLimit(asset.mime_type)) throw new Error('Could not read the stored upload');
    const bytes = Buffer.from(await file.arrayBuffer());
    if (!matchesMediaSignature(bytes, asset.mime_type)) throw new InvalidMediaError('The uploaded file does not match its media format.');

    // Direct-to-storage uploads can create a new asset row for the same file.
    // The existing owner/checksum unique index elects one asset across concurrent uploads.
    const checksum = createHash('sha256').update(bytes).digest('hex');
    const canonicalAsset = () => db.from('media_assets').select('id').eq('user_id', user.id)
      .eq('checksum_sha256', checksum).maybeSingle();
    let canonical = await canonicalAsset();
    if (canonical.error) throw canonical.error;
    if (!canonical.data) {
      const saved = await db.from('media_assets').update({ checksum_sha256: checksum })
        .eq('user_id', user.id).eq('id', asset.id).is('checksum_sha256', null);
      if (saved.error && saved.error.code !== '23505') throw saved.error;
      canonical = await canonicalAsset();
    }
    if (canonical.error || !canonical.data) throw new Error('Could not identify the stored upload');
    const id = campaignId(canonical.data.id);
    if (canonical.data.id !== asset.id) {
      const existing = await findPost(id);
      if (existing.error) throw existing.error;
      if (existing.data) {
        dispatch(existing.data);
        return NextResponse.json({ success: true, post: existing.data, duplicate: true });
      }
    }

    stage = 'decode media';
    const media = await prepareStoredMedia(bytes, asset.mime_type);
    stage = 'generate captions';
    const result = await generateSocialContent({
      ...media, targetPlatforms: platforms, language: settings.language, tone: 'Professional',
      captionLength: 'detailed', hashtagLimit: 12,
      brand: asset.media_type === 'video' ? access.brand : null,
    });
    const variants = platforms.map((platform) => {
      const copy = result.platforms[platform];
      if (!copy) throw new Error('Missing generated copy for ' + platform);
      const hashtags = parseHashtagList([...RATHINAM_DEFAULT_AUTO_TAGS, ...(copy.hashtags || [])]).slice(0, 12);
      const keywords = platform === 'youtube'
        ? Array.from(new Set(['Rathinam Technical Campus', 'RTC Coimbatore', ...(copy.keywords || [])])).slice(0, 15)
        : copy.keywords;
      let caption = copy.caption;
      const maxLen = captionLimits[platform];
      const existingTags = new Set((caption.match(/#[\p{L}\p{M}\p{N}_]+/gu) || []).map((t: string) => t.toLowerCase()));
      const extraTags = hashtags.filter((t) => !existingTags.has(t.toLowerCase()));
      const tagsLen = extraTags.length ? 2 + extraTags.join(' ').length : 0;
      if (caption.length + tagsLen > maxLen) {
        caption = caption.slice(0, Math.max(10, maxLen - tagsLen - 3)).trimEnd() + '...';
      }
      return {
        platform, caption, title: copy.title, hashtags, keywords,
        language: settings.language, tone: 'Professional', call_to_action: copy.call_to_action || '',
        youtube_privacy: platform === 'youtube' ? settings.youtube_privacy : null,
        alt_text: platform === 'instagram' && asset.media_type === 'image' ? (copy.alt_text || result.summary.slice(0, 300)) : null,
      };
    });
    stage = 'queue post';
    const { data: post, error: queueError } = await db.rpc('create_automatic_campaign', {
      owner_id: user.id, consent_revision: settings.revision,
      campaign: { id, media_asset_id: canonical.data.id, title: result.summary.slice(0, 200), status: 'approved',
        publishing_mode: 'automatic', target_platforms: platforms },
      variants, destinations: accounts.map((a) => ({ id: a.id })),
    });
    if (queueError) {
      if (/consent changed|destinations changed/i.test(queueError.message)) {
        return NextResponse.json({ error: 'Upload publishing settings changed. Review them and retry.' }, { status: 409 });
      }
      throw queueError;
    }
    if (!post?.id) throw new Error('Post was not queued');
    dispatch(post);
    return NextResponse.json({ success: true, post, source: result.source }, { status: 202 });
  } catch (error) {
    console.error('Upload automation failed at ' + stage, error instanceof Error ? error.message : error);
    if (error instanceof MediaGroundingError || error instanceof MediaToolsError || error instanceof InvalidMediaError) {
      return NextResponse.json({ error: error.message }, { status: 422 });
    }
    return NextResponse.json({ error: `Could not ${stage}. Retry automatic publishing from the attached file.` }, { status: 500 });
  }
}
