import { PlatformAdapter, OAuthAccountOption, OAuthUrlParams, OAuthTokenResult, PublishRequest, PublishResult } from '../types';
import { getYouTubeOAuthConfig } from '@/lib/auth/google-config';
import { decryptToken } from '@/lib/security/encryption';

const youtubeScopes = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];

export class YouTubeAdapter implements PlatformAdapter {
  platform = 'youtube' as const;

  private get clientId(): string {
    return getYouTubeOAuthConfig()?.clientId || '';
  }

  private get clientSecret(): string {
    return getYouTubeOAuthConfig()?.clientSecret || '';
  }

  getAuthorizationUrl({ redirectUri, state }: OAuthUrlParams): string {
    if (!this.clientId) {
      throw new Error('GOOGLE_CLIENT_ID is not configured');
    }

    const params = new URLSearchParams({
      client_id: this.clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: youtubeScopes.join(' '),
      access_type: 'offline',
      prompt: 'select_account consent',
      state: state,
    });

    return `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string, redirectUri: string): Promise<OAuthTokenResult> {
    const params = new URLSearchParams({
      code,
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: redirectUri,
      grant_type: 'authorization_code',
    });

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!tokenRes.ok) {
      const err = await tokenRes.text();
      throw new Error(`Google OAuth Token Exchange Failed: ${tokenRes.status} - ${err}`);
    }

    const tokenData = await tokenRes.json();
    const accessToken = tokenData.access_token;
    const refreshToken = tokenData.refresh_token;

    // Retrieve YouTube channel details
    const channelRes = await fetch(
      'https://www.googleapis.com/youtube/v3/channels?part=snippet,contentDetails&mine=true',
      { headers: { Authorization: `Bearer ${accessToken}` } }
    );

    const channels: OAuthAccountOption[] = [];
    const grantedScopes = (tokenData.scope || '').split(/\s+/);
    if (!youtubeScopes.every((scope) => grantedScopes.includes(scope))) {
      throw new Error('Required YouTube permissions were not granted');
    }

    if (channelRes.ok) {
      const channelData = await channelRes.json();
      for (const item of channelData.items || []) {
        if (!item?.id) continue;
        const channelTitle = item.snippet?.title || 'YouTube Channel';
        channels.push({
          accessToken,
          refreshToken,
          expiresInSeconds: tokenData.expires_in,
          externalAccountId: item.id,
          accountName: channelTitle,
          accountHandle: item.snippet?.customUrl || `@${channelTitle.replace(/\s+/g, '').toLowerCase()}`,
          avatarUrl: item.snippet?.thumbnails?.default?.url,
          grantedScopes,
          rawMetadata: { channelId: item.id, channelTitle },
        });
      }
    }

    if (channels.length !== 1) throw new Error('Select a single YouTube channel when connecting this account');

    return channels[0];
  }

  async refreshAccessToken(refreshToken: string, metadata?: Record<string, unknown>): Promise<{ accessToken: string; expiresInSeconds?: number }> {
    const clientId = (metadata?.clientId as string) || this.clientId;
    const clientSecret = typeof metadata?.encryptedClientSecret === 'string'
      ? decryptToken(metadata.encryptedClientSecret) : (metadata?.clientSecret as string) || this.clientSecret;
    if (!clientId || !clientSecret) {
      throw new Error('Google OAuth Client ID and Secret are required to refresh YouTube tokens');
    }
    const params = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      refresh_token: refreshToken,
      grant_type: 'refresh_token',
    });

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!res.ok) {
      throw new Error(`YouTube Token Refresh Failed: ${res.status}`);
    }

    const data = await res.json();
    return {
      accessToken: data.access_token,
      expiresInSeconds: data.expires_in,
    };
  }

  async validateToken(accessToken: string, accountId: string): Promise<boolean> {
    try {
      const res = await fetch(
        'https://www.googleapis.com/youtube/v3/channels?part=id&mine=true',
        { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(10_000) }
      );
      if (!res.ok) return false;
      const data = await res.json();
      return Array.isArray(data.items) && data.items.length === 1 && data.items[0]?.id === accountId;
    } catch {
      return false;
    }
  }

  private async initializeUpload(
    accessToken: string,
    videoTitle: string,
    videoDescription: string,
    tags: string[],
    privacyStatus: 'private' | 'unlisted' | 'public',
    contentType: string
  ) {
    const safeTitle = (videoTitle || 'SocialSync AI Video').replace(/[<>]/g, '').trim().slice(0, 100) || 'SocialSync AI Video';
    const safeDescription = (videoDescription || '').replace(/[<>]/g, '').trim().slice(0, 5000);
    const cleanedTags: string[] = [];
    let tagChars = 0;
    const seenTags = new Set<string>();
    for (const raw of (tags.length > 0 ? tags : ['RathinamTechnicalCampus', 'RTC', 'SocialSyncAI'])) {
      const clean = String(raw || '').replace(/^#+/, '').replace(/[<>]/g, '').trim().slice(0, 30);
      if (!clean) continue;
      const key = clean.toLowerCase();
      if (seenTags.has(key)) continue;
      if (tagChars + clean.length + (cleanedTags.length ? 1 : 0) > 450) break;
      seenTags.add(key);
      cleanedTags.push(clean);
      tagChars += clean.length + (cleanedTags.length > 1 ? 1 : 0);
    }

    return fetch(
      'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Upload-Content-Type': contentType,
        },
        signal: AbortSignal.timeout(15_000),
        redirect: 'error',
        body: JSON.stringify({
          snippet: {
            title: safeTitle,
            description: safeDescription,
            tags: cleanedTags.length > 0 ? cleanedTags : ['RathinamTechnicalCampus', 'RTC'],
            categoryId: '28',
          },
          status: {
            privacyStatus,
            selfDeclaredMadeForKids: false,
          },
        }),
      }
    );
  }

  async publish(request: PublishRequest): Promise<PublishResult> {
    const { text, title, mediaUrl, mediaType, mediaMimeType, mediaItems, tags = [], accessToken } = request;
    const effectiveUrl = mediaItems?.[0]?.url || mediaUrl;
    const effectiveType = mediaItems?.[0]?.type || mediaType;
    const uploadMime = mediaItems?.[0]?.mimeType || mediaMimeType || 'video/mp4';

    if (!accessToken) {
      return {
        success: false,
        errorCode: 'MISSING_ACCESS_TOKEN',
        errorMessage: 'No access token available for YouTube publishing. Please connect your YouTube account in Social Accounts.',
        actionRequired: 'Connect or reauthorize your YouTube account in Social Accounts.',
      };
    }

    if (effectiveType !== 'video' || !effectiveUrl) {
      return {
        success: false,
        errorCode: 'YOUTUBE_REQUIRES_VIDEO',
        errorMessage: 'YouTube publishing requires a valid video asset. Static images cannot be uploaded to YouTube directly.',
        actionRequired: 'Please attach a video file (MP4, MOV, WEBM) or convert your images to a slideshow video to publish to YouTube.',
      };
    }

    try {
      if (!await this.validateToken(accessToken, request.accountId)) {
        return { success: false, errorCode: 'RECONNECT', errorMessage: 'Reconnect the YouTube channel selected for this post.' };
      }
      const videoTitle = (title || text.split('\n')[0] || 'SocialSync AI Video').replace(/[<>]/g, '').trim().slice(0, 100) || 'SocialSync AI Video';
      const videoDescription = text;
      const requestedPrivacy = request.youtubePrivacy || 'public';

      const actualInitRes = await this.initializeUpload(accessToken, videoTitle, videoDescription, tags, requestedPrivacy, uploadMime);

      if (!actualInitRes.ok) {
        const errJson = await actualInitRes.json().catch(() => ({}));
        const isAuthErr = actualInitRes.status === 401;
        const googleReason = errJson.error?.message || errJson.error_description || (errJson.error?.errors && errJson.error.errors[0]?.message);
        return {
          success: false,
          errorCode: `YOUTUBE_INIT_FAILED_${actualInitRes.status}`,
          errorMessage: isAuthErr
            ? 'Google / YouTube access token expired. Reconnect your YouTube channel in Social Accounts, then retry this post.'
            : (googleReason || `YouTube upload initialization failed (${actualInitRes.status})`),
          actionRequired: isAuthErr
            ? 'Go to Social Accounts, reconnect YouTube with a fresh token, and click Retry on this post.'
            : actualInitRes.status === 403
              ? 'Check channel permissions, the upload quota, and the API project status in Google Cloud.'
              : undefined,
          rawResponse: errJson,
        };
      }

      const location = URL.parse(actualInitRes.headers.get('location') || '');
      if (!location || !['https://www.googleapis.com', 'https://youtube.googleapis.com'].includes(location.origin) ||
          location.username || location.password || location.pathname !== '/upload/youtube/v3/videos') {
        return {
          success: false,
          errorCode: 'NO_UPLOAD_URL',
          errorMessage: 'YouTube did not return a valid upload session.'
        };
      }

      const videoFileRes = await fetch(effectiveUrl, { redirect: 'follow', signal: AbortSignal.timeout(60_000) });
      if (!videoFileRes.ok) {
        return {
          success: false,
          errorCode: 'MEDIA_DOWNLOAD_FAILED',
          errorMessage: 'Could not fetch video file from storage to upload to YouTube.',
        };
      }

      const videoBuffer = await videoFileRes.arrayBuffer();
      const uploadRes = await fetch(location.toString(), {
        method: 'PUT',
        redirect: 'error',
        signal: AbortSignal.timeout(120_000),
        headers: {
          'Content-Type': uploadMime,
          'Content-Length': videoBuffer.byteLength.toString(),
        },
        body: videoBuffer,
      });

      if (!uploadRes.ok) {
        const uploadErr = await uploadRes.json().catch(() => ({}));
        return {
          success: false,
          errorCode: `YOUTUBE_UPLOAD_FAILED_${uploadRes.status}`,
          errorMessage: uploadErr.error?.message || 'Failed uploading video stream to YouTube',
          rawResponse: uploadErr,
        };
      }

      const uploadData = await uploadRes.json();
      const videoId = uploadData.id;
      const externalPostUrl = videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}` : undefined;
      const status = uploadData.status?.uploadStatus;
      if (['failed', 'rejected', 'deleted'].includes(status)) {
        return {
          success: false,
          externalPostId: videoId,
          externalPostUrl,
          errorMessage: 'YouTube rejected or removed this upload. Review the video in YouTube Studio.',
        };
      }

      return {
        success: true,
        processing: status !== 'processed',
        externalPostId: videoId,
        externalPostUrl,
        rawResponse: uploadData,
      };
    } catch (err: any) {
      return {
        success: false,
        errorCode: 'YOUTUBE_PUBLISH_EXCEPTION',
        errorMessage: err.message || 'Unexpected exception during YouTube publishing.',
      };
    }
  }
}
