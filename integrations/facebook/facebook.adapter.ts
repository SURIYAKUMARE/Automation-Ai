import { canPublishToMetaPage, listMetaPages, MetaPage } from '../meta-pages';
import { MissingMetaPermissionsError, readMetaPermissions } from '../meta-permissions';
import { PlatformAdapter, OAuthAccountOption, OAuthUrlParams, OAuthTokenResult, PublishRequest, PublishResult } from '../types';

export class FacebookOAuthError extends Error {}

type FacebookPage = MetaPage & { picture?: { data?: { url?: string } } };

export class FacebookAdapter implements PlatformAdapter {
  platform = 'facebook' as const;

  private get appId(): string {
    return process.env.META_APP_ID || '';
  }

  private get appSecret(): string {
    return process.env.META_APP_SECRET || '';
  }

  getAuthorizationUrl({ redirectUri, state }: OAuthUrlParams): string {
    if (!this.appId) {
      throw new Error('META_APP_ID is not configured');
    }

    const scopes = [
      'pages_show_list',
      'pages_read_engagement',
      'pages_manage_posts',
      'public_profile',
    ];

    if (process.env.META_ENABLE_INSIGHTS === 'true') scopes.push('read_insights');
    const params = new URLSearchParams({
      client_id: this.appId,
      redirect_uri: redirectUri,
      state: state,
      response_type: 'code',
      scope: scopes.join(','),
    });

    return `https://www.facebook.com/${process.env.META_GRAPH_VERSION || 'v23.0'}/dialog/oauth?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string, redirectUri: string): Promise<OAuthTokenResult> {
    const version = process.env.META_GRAPH_VERSION || 'v23.0';
    const params = new URLSearchParams({
      client_id: this.appId,
      client_secret: this.appSecret,
      redirect_uri: redirectUri,
      code: code,
    });

    const tokenRes = await fetch(`https://graph.facebook.com/${version}/oauth/access_token?${params.toString()}`);
    if (!tokenRes.ok) {
      throw new FacebookOAuthError('Meta rejected the Facebook connection. Start again from Social Accounts. If it keeps failing, ask the workspace administrator to check the Meta app’s access and callback settings.');
    }

    const tokenData = await tokenRes.json();
    const userAccessToken = tokenData.access_token;

    // Exchange for long-lived user token
    const longLivedParams = new URLSearchParams({
      grant_type: 'fb_exchange_token',
      client_id: this.appId,
      client_secret: this.appSecret,
      fb_exchange_token: userAccessToken,
    });

    const longLivedRes = await fetch(`https://graph.facebook.com/${version}/oauth/access_token?${longLivedParams.toString()}`);
    const longLivedData = longLivedRes.ok ? await longLivedRes.json() : tokenData;
    const finalUserToken = longLivedData.access_token || userAccessToken;

    const grantedScopes = await readMetaPermissions(finalUserToken, ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts']).catch((error: unknown) => {
      if (error instanceof MissingMetaPermissionsError) {
        throw new FacebookOAuthError(`Meta did not grant ${error.permissions.join(', ')}. Reconnect Facebook and approve Page publishing access.`);
      }
      throw new FacebookOAuthError('Meta could not verify Facebook Page permissions. Ask the workspace administrator to check the app’s Meta access.');
    });
    const pages = await listMetaPages<FacebookPage>(version, 'id,name,access_token,picture,tasks', finalUserToken).catch(() => {
      throw new FacebookOAuthError('Meta could not list your Facebook Pages. Check your Page access and reconnect.');
    });
    const eligible = pages.filter((page): page is FacebookPage & { access_token: string } => Boolean(page.access_token) && canPublishToMetaPage(page));
    if (!eligible.length) {
      throw new FacebookOAuthError('Meta returned no approved Facebook Page with publishing access. Ask a Page administrator for content access, then reconnect and select the Page.');
    }

    const accounts: OAuthAccountOption[] = eligible.map((page) => ({
      accessToken: page.access_token,
      expiresInSeconds: 0,
      externalAccountId: page.id,
      accountName: `${page.name} (Page)`,
      accountHandle: `@${page.name.replace(/\s+/g, '').toLowerCase()}`,
      avatarUrl: page.picture?.data?.url,
      grantedScopes,
      rawMetadata: { pageId: page.id, pageName: page.name },
    }));

    const [primary, ...additionalAccounts] = accounts;
    return {
      ...primary,
      ...(additionalAccounts.length ? { additionalAccounts } : {}),
    };
  }

  async validateToken(accessToken: string, accountId: string): Promise<boolean> {
    try {
      const res = await fetch(`https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v23.0'}/${encodeURIComponent(accountId)}?fields=id`, {
        headers: { Authorization: 'Bearer ' + accessToken },
        signal: AbortSignal.timeout(10_000),
      });
      return res.ok && (await res.json()).id === accountId;
    } catch {
      return false;
    }
  }

  private formatFbError(status: number, errJson: any): PublishResult {
    const isAuth = status === 401 || errJson?.error?.code === 190;
    return {
      success: false,
      errorCode: isAuth ? 'FB_PUBLISH_FAILED_401' : `FB_PUBLISH_FAILED_${status}`,
      errorMessage: errJson?.error?.message || `Facebook publishing failed with status ${status}`,
      actionRequired: isAuth
        ? 'Your Facebook Page token expired. Reconnect Facebook in Social Accounts.'
        : status === 403
          ? 'Check Facebook Page publishing role (Admin/Editor) and app permissions.'
          : undefined,
      rawResponse: errJson,
    };
  }

  private async uploadUnpublishedPhoto(
    version: string,
    accountId: string,
    accessToken: string,
    imageUrl: string
  ): Promise<{ id: string } | PublishResult> {
    const endpoint = `https://graph.facebook.com/${version}/${accountId}/photos`;

    const isAuthFailure = async (response: Response) => {
      if (response.status === 401 || response.status === 403) return true;
      const preview = await response.clone().json().catch(() => null);
      return preview?.error?.code === 190 || preview?.error?.code === 200;
    };

    if (imageUrl.startsWith('data:')) {
      const commaIdx = imageUrl.indexOf(',');
      const header = imageUrl.substring(0, commaIdx);
      const b64 = imageUrl.substring(commaIdx + 1);
      const mimeMatch = header.match(/data:([^;]+)/);
      const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
      const buf = Buffer.from(b64, 'base64');
      const formData = new FormData();
      formData.append('access_token', accessToken);
      formData.append('published', 'false');
      formData.append('source', new Blob([buf], { type: mime }), 'post-image.jpg');
      const res = await fetch(endpoint, { method: 'POST', body: formData, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) return this.formatFbError(res.status, await res.json().catch(() => ({})));
      const data = await res.json();
      return { id: data.id };
    }

    let res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        access_token: accessToken,
        published: 'false',
        url: imageUrl,
      }).toString(),
      signal: AbortSignal.timeout(30_000),
    });

    if (!res.ok && !(await isAuthFailure(res))) {
      try {
        const photoRes = await fetch(imageUrl, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
        if (photoRes.ok) {
          const photoBuf = await photoRes.arrayBuffer();
          const cType = photoRes.headers.get('content-type') || 'image/jpeg';
          const formData = new FormData();
          formData.append('access_token', accessToken);
          formData.append('published', 'false');
          formData.append('source', new Blob([photoBuf], { type: cType }), 'photo.jpg');
          res = await fetch(endpoint, { method: 'POST', body: formData, signal: AbortSignal.timeout(30_000) });
        }
      } catch {
        // Keep original response
      }
    }

    if (!res.ok) return this.formatFbError(res.status, await res.json().catch(() => ({})));
    const data = await res.json();
    return { id: data.id };
  }

  async publish(request: PublishRequest): Promise<PublishResult> {
    const { text, mediaUrl, mediaType, mediaItems, accessToken, accountId } = request;
    const version = process.env.META_GRAPH_VERSION || 'v23.0';

    try {
      // Multi-photo album post (2+ images) — upload concurrently while preserving order
      if (mediaItems && mediaItems.length > 1) {
        const uploads = await Promise.all(
          mediaItems.slice(0, 10).map((item) =>
            this.uploadUnpublishedPhoto(version, accountId, accessToken, item.url)
          )
        );
        const failedUpload = uploads.find((u): u is PublishResult => 'success' in u);
        if (failedUpload) return failedUpload;
        const mediaIds = (uploads as { id: string }[]).map((u) => u.id);

        const feedParams = new URLSearchParams({
          access_token: accessToken,
          message: text,
        });
        mediaIds.forEach((id, idx) => {
          feedParams.append(`attached_media[${idx}]`, JSON.stringify({ media_fbid: id }));
        });

        const feedRes = await fetch(`https://graph.facebook.com/${version}/${accountId}/feed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: feedParams.toString(),
        });
        if (!feedRes.ok) {
          return this.formatFbError(feedRes.status, await feedRes.json().catch(() => ({})));
        }
        const data = await feedRes.json();
        const postId = data.post_id || data.id;
        return {
          success: true,
          externalPostId: postId,
          externalPostUrl: `https://www.facebook.com/${postId}`,
          rawResponse: data,
        };
      }

      const effectiveUrl = mediaItems?.[0]?.url || mediaUrl;
      const effectiveType = mediaItems?.[0]?.type || mediaType;

      let endpoint = `https://graph.facebook.com/${version}/${accountId}/feed`;
      const bodyParams = new URLSearchParams({
        access_token: accessToken,
      });

      if (effectiveUrl) {
        if (effectiveType === 'video') {
          endpoint = `https://graph-video.facebook.com/${version}/${accountId}/videos`;
          bodyParams.append('description', text);
          bodyParams.append('file_url', effectiveUrl);
        } else if (effectiveUrl.startsWith('data:')) {
          endpoint = `https://graph.facebook.com/${version}/${accountId}/photos`;
          const commaIdx = effectiveUrl.indexOf(',');
          const header = effectiveUrl.substring(0, commaIdx);
          const b64 = effectiveUrl.substring(commaIdx + 1);
          let mime = 'image/jpeg';
          const mimeMatch = header.match(/data:([^;]+)/);
          if (mimeMatch) mime = mimeMatch[1];
          const buf = Buffer.from(b64, 'base64');
          const blob = new Blob([buf], { type: mime });
          const formData = new FormData();
          formData.append('access_token', accessToken);
          formData.append('caption', text);
          formData.append('source', blob, 'post-image.jpg');

          const res = await fetch(endpoint, { method: 'POST', body: formData });
          if (!res.ok) {
            return this.formatFbError(res.status, await res.json().catch(() => ({})));
          }

          const data = await res.json();
          const postId = data.post_id || data.id;
          return {
            success: true,
            externalPostId: postId,
            externalPostUrl: `https://www.facebook.com/${postId}`,
            rawResponse: data,
          };
        } else {
          endpoint = `https://graph.facebook.com/${version}/${accountId}/photos`;
          bodyParams.append('caption', text);
          bodyParams.append('url', effectiveUrl);
        }
      } else {
        bodyParams.append('message', text);
      }

      let res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: bodyParams.toString(),
        signal: AbortSignal.timeout(effectiveType === 'video' ? 60_000 : 30_000),
      });

      const shouldSkipFallback = async (response: Response) => {
        if (response.status === 401 || response.status === 403 || response.status >= 500) return true;
        const preview = await response.clone().json().catch(() => null);
        return preview?.error?.code === 190 || preview?.error?.code === 200;
      };

      // If video upload with file_url was rejected for URL fetch/format reasons, retry streaming the video buffer directly
      if (!res.ok && effectiveType === 'video' && effectiveUrl && !(await shouldSkipFallback(res))) {
        try {
          const videoRes = await fetch(effectiveUrl, { redirect: 'follow', signal: AbortSignal.timeout(60_000) });
          if (videoRes.ok) {
            const videoBuf = await videoRes.arrayBuffer();
            const formData = new FormData();
            formData.append('access_token', accessToken);
            formData.append('description', text);
            formData.append('source', new Blob([videoBuf], { type: 'video/mp4' }), 'video.mp4');
            res = await fetch(endpoint, { method: 'POST', body: formData, signal: AbortSignal.timeout(90_000) });
          }
        } catch {
          // Keep original response
        }
      }

      // If photo upload with url was rejected for URL fetch/format reasons, retry streaming the image buffer directly
      if (!res.ok && effectiveType !== 'video' && effectiveUrl && !(await shouldSkipFallback(res))) {
        try {
          const photoRes = await fetch(effectiveUrl, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
          if (photoRes.ok) {
            const photoBuf = await photoRes.arrayBuffer();
            const cType = photoRes.headers.get('content-type') || 'image/jpeg';
            const formData = new FormData();
            formData.append('access_token', accessToken);
            formData.append('caption', text);
            formData.append('source', new Blob([photoBuf], { type: cType }), 'photo.jpg');
            res = await fetch(`https://graph.facebook.com/${version}/${accountId}/photos`, {
              method: 'POST',
              body: formData,
              signal: AbortSignal.timeout(30_000),
            });
          }
        } catch {
          // Keep original response
        }
      }

      if (!res.ok) {
        return this.formatFbError(res.status, await res.json().catch(() => ({})));
      }

      const data = await res.json();
      const postId = data.post_id || data.id;
      return {
        success: true,
        externalPostId: postId,
        externalPostUrl: `https://www.facebook.com/${postId}`,
        rawResponse: data,
      };
    } catch (err: any) {
      return {
        success: false,
        errorCode: 'FB_PUBLISH_EXCEPTION',
        errorMessage: err.message || 'Unexpected exception during Facebook publishing.',
      };
    }
  }
}
