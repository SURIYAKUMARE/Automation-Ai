import { MissingMetaPermissionsError, readMetaPermissions } from '../meta-permissions';
import { PlatformAdapter, OAuthAccountOption, OAuthUrlParams, OAuthTokenResult, PublishRequest, PublishResult } from '../types';

export function getInstagramOAuthConfig() {
  const appId = process.env.INSTAGRAM_META_APP_ID?.trim();
  const appSecret = process.env.INSTAGRAM_META_APP_SECRET?.trim();
  const businessConfigId = process.env.INSTAGRAM_META_CONFIG_ID?.trim();
  if (appId || appSecret || businessConfigId) {
    return appId && appSecret && businessConfigId ? { appId, appSecret, businessConfigId } : undefined;
  }
  const legacyId = process.env.META_APP_ID?.trim();
  const legacySecret = process.env.META_APP_SECRET?.trim();
  if (legacyId && legacySecret) return { appId: legacyId, appSecret: legacySecret, businessConfigId: undefined };
}

export class InstagramOAuthError extends Error {
  constructor(readonly stage: string, message: string, readonly providerCode?: number) {
    super(message);
  }
}

type InstagramPage = {
  id: string;
  name: string;
  tasks?: string[];
  access_token?: string;
  instagram_business_account?: { id: string; username?: string; profile_picture_url?: string };
};

export class InstagramAdapter implements PlatformAdapter {
  platform = 'instagram' as const;

  private graphBase(metadata?: Record<string, any>): string {
    const version = process.env.META_GRAPH_VERSION || 'v23.0';
    if (metadata?.apiHost === 'graph.instagram.com') {
      return `https://graph.instagram.com/${version}`;
    }
    return `https://graph.facebook.com/${version}`;
  }

  getAuthorizationUrl({ redirectUri, state }: OAuthUrlParams): string {
    const config = getInstagramOAuthConfig();
    if (!config) throw new Error('Instagram OAuth is not configured');

    const scopes = [
      'instagram_basic',
      'instagram_content_publish',
      'pages_show_list',
      'pages_read_engagement',
    ];

    if (process.env.META_ENABLE_INSIGHTS === 'true') scopes.push('instagram_manage_insights', 'read_insights');
    const params = new URLSearchParams({
      client_id: config.appId,
      redirect_uri: redirectUri,
      state: state,
      response_type: 'code',
    });
    if (config.businessConfigId) {
      params.set('config_id', config.businessConfigId);
      params.set('override_default_response_type', 'true');
    } else {
      params.set('scope', scopes.join(','));
    }

    return `https://www.facebook.com/${process.env.META_GRAPH_VERSION || 'v23.0'}/dialog/oauth?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string, redirectUri: string, { facebookPageId }: { facebookPageId?: string } = {}): Promise<OAuthTokenResult> {
    const config = getInstagramOAuthConfig();
    if (!config) throw new Error('Instagram OAuth is not configured');
    const version = process.env.META_GRAPH_VERSION || 'v23.0';
    const params = new URLSearchParams({
      client_id: config.appId,
      client_secret: config.appSecret,
      redirect_uri: redirectUri,
      code: code,
    });

    const tokenRes = await fetch(`https://graph.facebook.com/${version}/oauth/access_token?${params.toString()}`);
    if (!tokenRes.ok) {
      const failure = await tokenRes.json().catch(() => null);
      const code = failure?.error?.code;
      throw new InstagramOAuthError('token_exchange',
        'Meta rejected the Instagram sign-in response. Start a fresh reconnect. If it fails again, the app administrator should verify the Meta app secret and callback URL.',
        typeof code === 'number' ? code : undefined);
    }

    const tokenData = await tokenRes.json();
    const userAccessToken = tokenData.access_token;

    // Exchange for long-lived access token
    const longLivedParams = new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: config.appId,
      client_secret: config.appSecret,
      fb_exchange_token: userAccessToken,
    });

    const longLivedRes = await fetch(`https://graph.facebook.com/${version}/oauth/access_token?${longLivedParams.toString()}`);
    const longLivedData = longLivedRes.ok ? await longLivedRes.json() : tokenData;
    const finalAccessToken = longLivedData.access_token || userAccessToken;

    const grantedScopes = await readMetaPermissions(finalAccessToken, [
      'pages_show_list',
      'pages_read_engagement',
      'instagram_basic',
      'instagram_content_publish',
    ]).catch((error: unknown) => {
      if (error instanceof MissingMetaPermissionsError) {
        throw new InstagramOAuthError('permissions', `Meta did not grant ${error.permissions.join(', ')}. Reconnect and approve the Instagram publishing and Facebook Page permissions.`);
      }
      throw new InstagramOAuthError('permissions', 'Meta could not verify the Instagram and Facebook Page permissions. Check your access to the linked Page and try again.');
    });

    // The targeted reconnect can query the known Page directly with the newly approved user token.
    const pagePath = facebookPageId ? encodeURIComponent(facebookPageId) : 'me/accounts';
    const pagesUrl = new URL(`https://graph.facebook.com/${version}/${pagePath}`);
    pagesUrl.searchParams.set('fields', facebookPageId
      ? 'id,name,access_token,instagram_business_account{id,username,profile_picture_url}'
      : 'id,name,tasks,instagram_business_account{id,username,profile_picture_url}');
    const pagesRes = await fetch(pagesUrl, { headers: { Authorization: 'Bearer ' + finalAccessToken }, signal: AbortSignal.timeout(12_000) });

    if (!pagesRes.ok) {
      throw new InstagramOAuthError('pages', facebookPageId
        ? 'Meta did not allow access to the selected Facebook Page. In Meta, edit the requested access and explicitly approve that Page before finishing.'
        : 'Meta could not read your Facebook Pages. Check that the Facebook account has access to the Page linked to Instagram, then reconnect.');
    }

    const pagesData = await pagesRes.json();
    const pages: InstagramPage[] = facebookPageId ? (pagesData.id === facebookPageId ? [pagesData] : []) : (pagesData.data || []);
    const discovered: OAuthAccountOption[] = [];
    const seenIds = new Set<string>();

    const eligiblePages = pages.filter((page) => page.instagram_business_account?.id);
    // Prioritize pages where content creation/management task is explicitly granted
    eligiblePages.sort((a, b) => {
      const hasTask = (p: InstagramPage) =>
        !p.tasks ||
        p.tasks.length === 0 ||
        p.tasks.some((t: string) =>
          ['CREATE_CONTENT', 'MANAGE', 'ADMINISTER', 'MODERATE', 'EDIT_POSTS', 'ANALYZE'].includes(t.toUpperCase()) ||
          t.toLowerCase().includes('content') ||
          t.toLowerCase().includes('manage')
        );
      return Number(hasTask(b)) - Number(hasTask(a));
    });

    for (const page of eligiblePages) {
      const ig = page.instagram_business_account;
      if (!ig?.id || seenIds.has(ig.id)) continue;
      seenIds.add(ig.id);
      discovered.push({
        accessToken: page.access_token || finalAccessToken,
        expiresInSeconds: longLivedData.expires_in || 5184000,
        externalAccountId: ig.id,
        accountName: ig.username || 'Instagram Professional',
        accountHandle: ig.username ? `@${ig.username}` : undefined,
        avatarUrl: ig.profile_picture_url,
        grantedScopes,
        rawMetadata: { ...ig, pageId: page.id, pageName: page.name },
      });
    }

    if (discovered.length === 0) {
      throw new InstagramOAuthError('instagram_account', 'Meta returned no Instagram Professional account linked to the Facebook Pages you approved. Select the linked Page when reconnecting.');
    }

    const [primary, ...additionalAccounts] = discovered;
    return {
      ...primary,
      ...(additionalAccounts.length ? { additionalAccounts } : {}),
    };
  }

  async validateToken(accessToken: string, accountId: string, metadata?: Record<string, any>): Promise<boolean> {
    try {
      const base = this.graphBase(metadata);
      const target = metadata?.apiHost === 'graph.instagram.com' ? `${base}/me?fields=id,user_id` : `${base}/${encodeURIComponent(accountId)}?fields=id`;
      const res = await fetch(target, {
        headers: { Authorization: 'Bearer ' + accessToken },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return false;
      const body = await res.json();
      return body.id === accountId || body.user_id === accountId;
    } catch {
      return false;
    }
  }

  private async waitForContainer(
    baseUrl: string,
    creationId: string,
    accessToken: string,
    isVideo: boolean
  ): Promise<{ ready: true } | { ready: false; result: PublishResult }> {
    const deadline = Date.now() + (isVideo ? 24_000 : 6_000);
    let delay = isVideo ? 1200 : 400;

    while (Date.now() + delay < deadline) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 3500);
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      const statusRes = await fetch(
        `${baseUrl}/${creationId}?fields=status_code,status`,
        { headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(Math.min(remaining, 5000)) }
      ).catch(() => null);

      if (statusRes?.ok) {
        const statusData = await statusRes.json();
        if (statusData.status_code === 'FINISHED') {
          return { ready: true };
        }
        if (['ERROR', 'EXPIRED'].includes(statusData.status_code)) {
          return {
            ready: false,
            result: {
              success: false,
              errorCode: 'IG_CONTAINER_PROCESSING_ERROR',
              errorMessage: statusData.status || 'Instagram could not prepare this media container.',
            },
          };
        }
        if (statusData.status_code === 'PUBLISHED') {
          return { ready: false, result: { success: false, errorCode: 'IG_PUBLISH_EXCEPTION',
            errorMessage: 'Instagram reports the container is already published. Check the destination before retrying.' } };
        }
      } else if (statusRes) {
        const failure = await statusRes.json().catch(() => ({}));
        const isAuth = statusRes.status === 401 || failure?.error?.code === 190;
        if (isAuth) return { ready: false, result: this.containerFailure(statusRes.status, failure, 'Reconnect Instagram and retry.') };
      }
    }

    return {
      ready: false,
      result: {
        success: false,
        errorCode: 'IG_CONTAINER_NOT_READY',
        errorMessage: 'Instagram is still preparing the media.',
      },
    };
  }

  private containerFailure(status: number, errJson: any, fallbackMessage: string): PublishResult {
    const isAuth = status === 401 || errJson?.error?.code === 190 || errJson?.error?.type === 'OAuthException';
    return {
      success: false,
      errorCode: isAuth ? 'IG_CONTAINER_FAILED_401' : `IG_CONTAINER_FAILED_${status}`,
      errorMessage: errJson?.error?.message || fallbackMessage,
      actionRequired: isAuth
        ? 'Your Instagram token expired or lacks publishing permission. Reconnect Instagram in Social Accounts.'
        : status === 400
          ? 'Check the media format (JPEG for photos, H.264 MP4 for Reels) and URL accessibility.'
          : undefined,
      rawResponse: errJson,
    };
  }

  async publish(request: PublishRequest): Promise<PublishResult> {
    const { text, mediaUrl, mediaType, mediaItems, accessToken, accountId, metadata } = request;
    const baseUrl = this.graphBase(metadata);
    const items =
      mediaItems && mediaItems.length > 0
        ? mediaItems
        : mediaUrl
        ? [{ url: mediaUrl, type: mediaType || 'image', altText: request.altText }]
        : [];

    if (items.length === 0) {
      return {
        success: false,
        errorCode: 'INSTAGRAM_REQUIRES_MEDIA',
        errorMessage: 'Instagram publishing requires an image or video asset. Pure text posts are not supported by the Instagram Graph API.',
        actionRequired: 'Attach a JPEG image, multiple images for a carousel, or a compatible Reel video to post to Instagram.',
      };
    }

    try {
      let creationId: string;

      if (items.length > 1) {
        // Multi-image Carousel flow (2-10 images)
        const childIds: string[] = [];
        for (const item of items.slice(0, 10)) {
          const childParams = new URLSearchParams({
            is_carousel_item: 'true',
            access_token: accessToken,
          });
          if (item.type === 'video') {
            childParams.append('media_type', 'VIDEO');
            childParams.append('video_url', item.url);
          } else {
            childParams.append('image_url', item.url);
            if (item.altText?.trim()) childParams.append('alt_text', item.altText.trim());
          }

          const childRes = await fetch(`${baseUrl}/${accountId}/media`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: childParams.toString(),
          });
          if (!childRes.ok) {
            const errJson = await childRes.json().catch(() => ({}));
            return this.containerFailure(childRes.status, errJson, `Instagram carousel item creation failed (${childRes.status})`);
          }
          const childData = await childRes.json();
          if (typeof childData.id !== 'string' || !childData.id) {
            return { success: false, errorCode: 'IG_CONTAINER_NOT_READY', errorMessage: 'Instagram did not return a carousel item container.' };
          }
          const childWait = await this.waitForContainer(baseUrl, childData.id, accessToken, item.type === 'video');
          if (!childWait.ready) return childWait.result;
          childIds.push(childData.id);
        }

        const carouselParams = new URLSearchParams({
          media_type: 'CAROUSEL',
          children: childIds.join(','),
          caption: text,
          access_token: accessToken,
        });
        const carouselRes = await fetch(`${baseUrl}/${accountId}/media`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: carouselParams.toString(),
        });
        if (!carouselRes.ok) {
          const errJson = await carouselRes.json().catch(() => ({}));
          return this.containerFailure(carouselRes.status, errJson, `Instagram carousel creation failed (${carouselRes.status})`);
        }
        const carouselData = await carouselRes.json();
        if (typeof carouselData.id !== 'string' || !carouselData.id) {
          return { success: false, errorCode: 'IG_CONTAINER_NOT_READY', errorMessage: 'Instagram did not return a carousel container.' };
        }
        const parentWait = await this.waitForContainer(baseUrl, carouselData.id, accessToken, false);
        if (!parentWait.ready) return parentWait.result;
        creationId = carouselData.id;
      } else {
        // Single Photo or Video Reel
        const primary = items[0];
        const isVideo = primary.type === 'video';
        const containerParams = new URLSearchParams({
          caption: text,
          access_token: accessToken,
        });

        if (isVideo) {
          containerParams.append('media_type', 'REELS');
          containerParams.append('video_url', primary.url);
          containerParams.append('share_to_feed', 'true');
        } else {
          containerParams.append('image_url', primary.url);
          if (primary.altText?.trim()) containerParams.append('alt_text', primary.altText.trim());
        }

        const createRes = await fetch(`${baseUrl}/${accountId}/media`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: containerParams.toString(),
        });

        if (!createRes.ok) {
          const errJson = await createRes.json().catch(() => ({}));
          return this.containerFailure(createRes.status, errJson, `Instagram container creation failed (${createRes.status})`);
        }

        const createData = await createRes.json();
        if (typeof createData.id !== 'string' || !createData.id) {
          return { success: false, errorCode: 'IG_CONTAINER_NOT_READY', errorMessage: 'Instagram did not return a media container.' };
        }
        const wait = await this.waitForContainer(baseUrl, createData.id, accessToken, isVideo);
        if (!wait.ready) return wait.result;
        creationId = createData.id;
      }

      // Publish the prepared container
      const publishParams = new URLSearchParams({
        creation_id: creationId,
        access_token: accessToken,
      });

      const publishContainer = () => fetch(`${baseUrl}/${accountId}/media_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: publishParams.toString(),
        signal: AbortSignal.timeout(8000),
      });
      let publishRes = await publishContainer();
      let publishData = await publishRes.json().catch(() => ({}));

      // Meta explicitly declined this request. Give the same container time to become available.
      if (!publishRes.ok && publishData.error?.code === 9007) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
        publishRes = await publishContainer();
        publishData = await publishRes.json().catch(() => ({}));
      }

      if (!publishRes.ok) {
        const isAuth = publishRes.status === 401 || publishData.error?.code === 190;
        return {
          success: false,
          errorCode: isAuth ? 'IG_PUBLISH_FAILED_401' : publishData.error?.code === 9007
            ? 'IG_CONTAINER_NOT_READY' : `IG_PUBLISH_FAILED_${publishRes.status}`,
          errorMessage: publishData.error?.message || 'Instagram final publish execution failed.',
          rawResponse: publishData,
        };
      }

      const mediaId = publishData.id;

      // Retrieve post permalink
      let permalink: string | undefined;
      if (mediaId) {
        const response = await fetch(
          `${baseUrl}/${mediaId}?fields=permalink`,
          { headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(8000) }
        ).catch(() => null);
        if (response?.ok) permalink = (await response.json().catch(() => ({}))).permalink;
      }

      return {
        success: true,
        externalPostId: mediaId,
        externalPostUrl: permalink,
        rawResponse: publishData,
      };
    } catch (err: any) {
      return {
        success: false,
        errorCode: 'IG_PUBLISH_EXCEPTION',
        errorMessage: err.message || 'Unexpected exception during Instagram publishing.',
      };
    }
  }
}
