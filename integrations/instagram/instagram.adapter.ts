import { canPublishToMetaPage, listMetaPages, MetaPage } from '../meta-pages';
import { instagramGraphBase, instagramPermalink } from '../../lib/publishing/instagram-receipt';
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

const instagramLoginScopes = ['instagram_business_basic', 'instagram_business_content_publish'];
const instagramLoginMetadata = { apiHost: 'graph.instagram.com' };

export function getDirectInstagramOAuthConfig() {
  const appId = process.env.INSTAGRAM_APP_ID?.trim();
  const appSecret = process.env.INSTAGRAM_APP_SECRET?.trim();
  if (appId && appSecret) return { appId, appSecret };
}

export class InstagramOAuthError extends Error {
  constructor(readonly stage: string, message: string, readonly providerCode?: number) {
    super(message);
  }
}

type InstagramPage = MetaPage & {
  instagram_business_account?: { id: string; username?: string; profile_picture_url?: string };
};

function igProfileUrl() {
  return instagramGraphBase(instagramLoginMetadata) + '/me?fields=user_id,username';
}

export class InstagramAdapter implements PlatformAdapter {
  platform = 'instagram' as const;

  getAuthorizationUrl({ redirectUri, state, instagramLogin }: OAuthUrlParams): string {
    if (instagramLogin) {
      const config = getDirectInstagramOAuthConfig();
      if (!config) throw new Error('Instagram Login is not configured');
      const url = new URL('https://www.instagram.com/oauth/authorize');
      url.search = new URLSearchParams({
        client_id: config.appId, redirect_uri: redirectUri, state, response_type: 'code',
        scope: instagramLoginScopes.join(','), enable_fb_login: 'false', force_reauth: 'true',
      }).toString();
      return url.toString();
    }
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

  async exchangeCodeForToken(code: string, redirectUri: string, { facebookPageId, instagramLogin }: { facebookPageId?: string; instagramLogin?: boolean } = {}): Promise<OAuthTokenResult> {
    if (instagramLogin) return this.exchangeInstagramLogin(code, redirectUri);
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

    const fields = 'id,name,access_token,instagram_business_account{id,username,profile_picture_url}';
    let pages: InstagramPage[];
    try {
      if (facebookPageId) {
        const url = new URL(`https://graph.facebook.com/${version}/${encodeURIComponent(facebookPageId)}`);
        url.searchParams.set('fields', fields);
        const res = await fetch(url, { headers: { Authorization: `Bearer ${finalAccessToken}` }, signal: AbortSignal.timeout(12_000) });
        if (!res.ok) throw new Error('Meta could not retrieve the selected Page.');
        const page: InstagramPage = await res.json();
        pages = page.id === facebookPageId ? [page] : [];
      } else {
        pages = await listMetaPages<InstagramPage>(version, `${fields},tasks`, finalAccessToken);
      }
    } catch {
      throw new InstagramOAuthError('pages', facebookPageId
        ? 'Meta did not allow access to the selected Facebook Page. In Meta, edit the requested access and explicitly approve that Page before finishing.'
        : 'Meta could not read your Facebook Pages. Check that the Facebook account has access to the Page linked to Instagram, then reconnect.');
    }

    const discovered: OAuthAccountOption[] = [];
    const seenIds = new Set<string>();
    for (const page of pages.filter(canPublishToMetaPage)) {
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
      throw new InstagramOAuthError('instagram_account', 'Meta returned no Instagram Professional account linked to an approved Page with content access. Link your Instagram account to its Facebook Page, check your content access, then reconnect and approve that Page.');
    }

    const [primary, ...additionalAccounts] = discovered;
    return {
      ...primary,
      ...(additionalAccounts.length ? { additionalAccounts } : {}),
    };
  }

  private async exchangeInstagramLogin(code: string, redirectUri: string): Promise<OAuthTokenResult> {
    const config = getDirectInstagramOAuthConfig();
    if (!config) throw new Error('Instagram Login is not configured');
    const form = new FormData();
    for (const [name, value] of Object.entries({
      client_id: config.appId, client_secret: config.appSecret, redirect_uri: redirectUri,
      grant_type: 'authorization_code', code,
    })) form.set(name, value);
    const options = { signal: AbortSignal.timeout(10_000), redirect: 'error' as const };
    const shortResponse = await fetch('https://api.instagram.com/oauth/access_token', { ...options, method: 'POST', body: form });
    if (!shortResponse.ok) throw new InstagramOAuthError('token_exchange', 'Instagram could not verify the sign-in. Start the connection again.');
    const payload = await shortResponse.json();
    const shortToken = payload.data?.[0] ?? payload;
    const scopes: string[] = typeof shortToken.permissions === 'string'
      ? shortToken.permissions.split(/[,\s]+/) : Array.isArray(shortToken.permissions) ? shortToken.permissions : [];
    if (!instagramLoginScopes.every((scope) => scopes.includes(scope))) {
      throw new InstagramOAuthError('permissions', 'Approve Instagram account access and content publishing, then reconnect.');
    }
    if (typeof shortToken.access_token !== 'string' || !shortToken.access_token) throw new Error('Instagram returned no access token');

    const exchange = new URL('https://graph.instagram.com/access_token');
    exchange.search = new URLSearchParams({
      grant_type: 'ig_exchange_token', client_secret: config.appSecret, access_token: shortToken.access_token,
    }).toString();
    const longResponse = await fetch(exchange, options);
    if (!longResponse.ok) throw new InstagramOAuthError('token_exchange', 'Instagram could not create a long-lived connection. Try again.');
    const token = await longResponse.json();
    if (typeof token.access_token !== 'string' || !token.access_token || !Number.isFinite(token.expires_in) || token.expires_in <= 0) {
      throw new Error('Instagram returned an invalid long-lived token');
    }
    const profileResponse = await fetch(igProfileUrl(), {
      ...options, headers: { Authorization: 'Bearer ' + token.access_token },
    });
    const profilePayload = profileResponse.ok ? await profileResponse.json() : null;
    const profile = profilePayload?.data?.[0] ?? profilePayload;
    if (!profile || typeof profile.username !== 'string' || !profile.username ||
        typeof profile.user_id !== 'string' || !/^\d+$/.test(profile.user_id)) {
      throw new InstagramOAuthError('instagram_account', 'Instagram could not verify a Business or Creator account.');
    }
    return {
      accessToken: token.access_token, refreshToken: token.access_token, expiresInSeconds: token.expires_in,
      externalAccountId: profile.user_id, accountName: profile.username, accountHandle: '@' + profile.username,
      grantedScopes: scopes, rawMetadata: instagramLoginMetadata,
    };
  }

  async refreshAccessToken(token: string, metadata?: Record<string, unknown>) {
    if (metadata?.apiHost !== 'graph.instagram.com') throw new Error('Reconnect the linked Instagram account');
    const url = new URL('https://graph.instagram.com/refresh_access_token');
    url.search = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token }).toString();
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000), redirect: 'error' });
    if (!response.ok) throw new Error('Instagram token refresh failed');
    const refreshed = await response.json();
    if (typeof refreshed.access_token !== 'string' || !refreshed.access_token ||
        !Number.isFinite(refreshed.expires_in) || refreshed.expires_in <= 0) {
      throw new Error('Instagram returned an invalid refreshed token');
    }
    return { accessToken: refreshed.access_token, refreshToken: refreshed.access_token, expiresInSeconds: refreshed.expires_in };
  }

  async validateToken(accessToken: string, accountId: string, metadata?: Record<string, any>): Promise<boolean> {
    try {
      const base = instagramGraphBase(metadata);
      const target = metadata?.apiHost === 'graph.instagram.com' ? `${base}/me?fields=user_id` : `${base}/${encodeURIComponent(accountId)}?fields=id`;
      const res = await fetch(target, {
        headers: { Authorization: 'Bearer ' + accessToken },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return false;
      const payload = await res.json();
      const body = payload.data?.[0] ?? payload;
      return body.id === accountId || String(body.user_id ?? '') === accountId;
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
    const deadline = Date.now() + (isVideo ? 34_000 : 6_000);
    let delay = isVideo ? 500 : 200;
    const maxDelay = isVideo ? 1200 : 600;

    while (Date.now() + delay < deadline) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(Math.round(delay * 1.5), maxDelay);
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
              errorMessage: 'Instagram could not prepare this media container.',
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
      errorMessage: fallbackMessage,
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
    const baseUrl = instagramGraphBase(metadata);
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

    let finalSubmissionStarted = false;
    try {
      let creationId: string;

      if (items.length > 1) {
        // Multi-image Carousel flow (2-10 images) — create and wait for child containers concurrently
        const childResults = await Promise.all(items.slice(0, 10).map(async (item) => {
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
            signal: AbortSignal.timeout(20_000),
          });
          if (!childRes.ok) {
            const errJson = await childRes.json().catch(() => ({}));
            return {
              ok: false as const,
              result: this.containerFailure(childRes.status, errJson, `Instagram carousel item creation failed (${childRes.status})`),
            };
          }
          const childData = await childRes.json();
          if (typeof childData.id !== 'string' || !childData.id) {
            return {
              ok: false as const,
              result: { success: false, errorCode: 'IG_CONTAINER_NOT_READY', errorMessage: 'Instagram did not return a carousel item container.' },
            };
          }
          const childWait = await this.waitForContainer(baseUrl, childData.id, accessToken, item.type === 'video');
          if (!childWait.ready) return { ok: false as const, result: childWait.result };
          return { ok: true as const, id: childData.id };
        }));

        const childIds: string[] = [];
        for (const entry of childResults) {
          if (!entry.ok) return entry.result;
          childIds.push(entry.id);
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
          signal: AbortSignal.timeout(20_000),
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
          signal: AbortSignal.timeout(20_000),
        }).catch(() => null);

        if (!createRes) {
          return { success: false, errorCode: 'IG_CONTAINER_FAILED_503', errorMessage: 'Instagram did not respond while preparing the media.' };
        }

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

      try {
        await request.onInstagramSubmit?.(creationId);
      } catch {
        return { success: false, errorCode: 'IG_CONTAINER_FAILED_503', errorMessage: 'Could not save the Instagram submission.' };
      }
      finalSubmissionStarted = true;
      const publishRes = await fetch(`${baseUrl}/${accountId}/media_publish`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: publishParams.toString(),
        signal: AbortSignal.timeout(8000),
      });
      const publishData = await publishRes.json().catch(() => ({}));

      if (!publishRes.ok) {
        const isAuth = publishRes.status === 401 || publishData.error?.code === 190;
        return {
          success: false,
          errorCode: isAuth ? 'IG_PUBLISH_FAILED_401' : publishData.error?.code === 9007
            ? 'IG_PUBLISH_EXCEPTION' : `IG_PUBLISH_FAILED_${publishRes.status}`,
          errorMessage: 'Instagram rejected the final publish request. Check the account permissions and media requirements.',
          rawResponse: publishData,
        };
      }

      const mediaId = publishData.id;
      if (typeof mediaId !== 'string' || !/^\d+$/.test(mediaId)) {
        return { success: false, errorCode: 'IG_PUBLISH_EXCEPTION', errorMessage: 'Instagram returned no valid publication receipt.' };
      }

      const response = await fetch(
        `${baseUrl}/${mediaId}?fields=permalink`,
        { headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(8000) }
      ).catch(() => null);
      const permalink = response?.ok ? instagramPermalink((await response.json().catch(() => ({}))).permalink) : undefined;

      return {
        success: true,
        processing: !permalink,
        externalPostId: mediaId,
        externalPostUrl: permalink,
        rawResponse: publishData,
      };
    } catch {
      return {
        success: false,
        errorCode: finalSubmissionStarted ? 'IG_PUBLISH_EXCEPTION' : 'IG_CONTAINER_FAILED_503',
        errorMessage: finalSubmissionStarted ? 'Instagram did not confirm publication.' : 'Instagram could not prepare the media.',
      };
    }
  }
}
