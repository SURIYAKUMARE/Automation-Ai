import type { PlatformAdapter, OAuthUrlParams, OAuthTokenResult, PublishRequest, PublishResult } from '../types';

export class LinkedInOAuthError extends Error {}

export class LinkedInAdapter implements PlatformAdapter {
  platform = 'linkedin' as const;

  private get clientId(): string {
    return process.env.LINKEDIN_CLIENT_ID || '';
  }

  private get clientSecret(): string {
    return process.env.LINKEDIN_CLIENT_SECRET || '';
  }

  getAuthorizationUrl({ redirectUri, state }: OAuthUrlParams): string {
    if (!this.clientId) {
      throw new Error('LINKEDIN_CLIENT_ID is not configured in environment variables');
    }

    const scopes = ['openid', 'profile', 'email', 'w_member_social'];
    if (process.env.LINKEDIN_ENABLE_MEMBER_ANALYTICS === 'true') scopes.push('r_member_postAnalytics');
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: redirectUri,
      state: state,
      scope: scopes.join(' '),
    });

    return `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
  }

  async exchangeCodeForToken(code: string, redirectUri: string): Promise<OAuthTokenResult> {
    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      code: code,
      redirect_uri: redirectUri,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });

    const tokenRes = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
    });

    if (!tokenRes.ok) {
      const errBody = await tokenRes.text();
      throw new Error(`LinkedIn OAuth Token Exchange Failed: ${tokenRes.status} - ${errBody}`);
    }

    const tokenData = await tokenRes.json();
    const accessToken = tokenData.access_token;
    const expiresIn = tokenData.expires_in;
    const grantedScopes = typeof tokenData.scope === 'string'
      ? tokenData.scope.split(/[ ,]+/).filter(Boolean)
      : ['openid', 'profile', 'email', 'w_member_social'];
    if (!grantedScopes.includes('w_member_social')) {
      throw new LinkedInOAuthError('LinkedIn did not grant publishing access. Reconnect and allow Share on LinkedIn.');
    }

    // Fetch user profile info via OpenID userinfo endpoint
    const profileRes = await fetch('https://api.linkedin.com/v2/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!profileRes.ok) {
      const profileErr = await profileRes.text();
      throw new Error(`Failed to retrieve LinkedIn user profile: ${profileRes.status} - ${profileErr}`);
    }

    const profileData = await profileRes.json();
    const externalAccountId = profileData.sub;
    if (typeof externalAccountId !== 'string' || !externalAccountId) {
      throw new LinkedInOAuthError('LinkedIn could not verify your member profile. Reconnect your LinkedIn account.');
    }
    const accountName = profileData.name || `${profileData.given_name || ''} ${profileData.family_name || ''}`.trim() || 'LinkedIn Member';
    const avatarUrl = profileData.picture || null;

    return {
      accessToken,
      refreshToken: tokenData.refresh_token,
      expiresInSeconds: expiresIn,
      externalAccountId,
      accountName,
      accountHandle: profileData.email || profileData.sub,
      avatarUrl,
      grantedScopes,
      rawMetadata: profileData,
    };
  }

  async refreshAccessToken(refreshToken: string) {
    const response = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
      method: 'POST',
      signal: AbortSignal.timeout(10_000),
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }),
    });
    if (!response.ok) throw new Error('LinkedIn refresh unavailable');
    const token = await response.json();
    return { accessToken: token.access_token, expiresInSeconds: token.expires_in, refreshToken: token.refresh_token };
  }

  async validateToken(accessToken: string, accountId: string): Promise<boolean> {
    try {
      const res = await fetch('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) return (await res.json()).sub === accountId;
      const legacy = await fetch('https://api.linkedin.com/v2/me', {
        headers: { Authorization: `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(10_000),
      });
      return legacy.ok && (await legacy.json()).id === accountId;
    } catch {
      return false;
    }
  }

  private async downloadMedia(mediaUrl: string, defaultMime: string): Promise<{ buffer: Buffer; mimeType: string } | null> {
    try {
      if (mediaUrl.startsWith('data:')) {
        const commaIdx = mediaUrl.indexOf(',');
        const header = mediaUrl.substring(0, commaIdx);
        const b64 = mediaUrl.substring(commaIdx + 1);
        const mimeMatch = header.match(/data:([^;]+)/);
        return { buffer: Buffer.from(b64, 'base64'), mimeType: mimeMatch ? mimeMatch[1] : defaultMime };
      }
      const fileRes = await fetch(mediaUrl, { redirect: 'follow', signal: AbortSignal.timeout(60_000) });
      if (!fileRes.ok) {
        console.warn('Could not fetch LinkedIn media asset:', fileRes.status);
        return null;
      }
      const cType = fileRes.headers.get('content-type');
      const mimeType = cType ? cType.split(';')[0].trim() : defaultMime;
      const arrayBuf = await fileRes.arrayBuffer();
      return { buffer: Buffer.from(arrayBuf), mimeType };
    } catch (bufErr) {
      console.warn('Error reading media asset for LinkedIn publishing:', bufErr);
      return null;
    }
  }

  private async uploadRestImage(
    bytes: Buffer,
    mimeType: string,
    author: string,
    token: string,
    versionCandidates: string[]
  ): Promise<string | null> {
    for (const v of versionCandidates) {
      try {
        const initRes = await fetch('https://api.linkedin.com/rest/images?action=initializeUpload', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'LinkedIn-Version': v,
            'X-Restli-Protocol-Version': '2.0.0',
          },
          body: JSON.stringify({ initializeUploadRequest: { owner: author } }),
        });

        if (initRes.ok) {
          const initData = await initRes.json();
          const uploadUrl = initData.value?.uploadUrl;
          const imageUrn = initData.value?.image;
          if (uploadUrl && imageUrn) {
            let putRes = await fetch(uploadUrl, {
              method: 'PUT',
              headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': mimeType || 'application/octet-stream',
              },
              body: new Uint8Array(bytes),
            });
            if (!putRes.ok && putRes.status !== 201) {
              putRes = await fetch(uploadUrl, {
                method: 'PUT',
                headers: { 'Content-Type': mimeType || 'application/octet-stream' },
                body: new Uint8Array(bytes),
              });
            }
            if (putRes.ok || putRes.status === 201) return imageUrn;
          }
        }
      } catch (restImgErr) {
        console.warn(`LinkedIn /rest/images initialize failed with version ${v}:`, restImgErr);
      }
    }
    return null;
  }

  private async uploadUgcAsset(
    bytes: Buffer,
    mimeType: string,
    isVideo: boolean,
    author: string,
    token: string
  ): Promise<string | null> {
    try {
      const recipe = isVideo
        ? 'urn:li:digitalmediaRecipe:feedshare-video'
        : 'urn:li:digitalmediaRecipe:feedshare-image';

      const registerRes = await fetch('https://api.linkedin.com/v2/assets?action=registerUpload', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-Restli-Protocol-Version': '2.0.0',
        },
        body: JSON.stringify({
          registerUploadRequest: {
            recipes: [recipe],
            owner: author,
            serviceRelationships: [{ relationshipType: 'OWNER', identifier: 'urn:li:userGeneratedContent' }],
          },
        }),
      });

      if (!registerRes.ok) return null;
      const regData = await registerRes.json();
      const uploadMechanism = regData.value?.uploadMechanism?.['com.linkedin.digitalmedia.uploading.MediaUploadHttpRequest'];
      const uploadUrl = uploadMechanism?.uploadUrl;
      const regHeaders = uploadMechanism?.headers || {};
      const assetUrn = regData.value?.asset;
      if (!uploadUrl || !assetUrn) return null;

      let putRes = await fetch(uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': mimeType || 'application/octet-stream', ...regHeaders },
        body: new Uint8Array(bytes),
      });
      if (!putRes.ok && putRes.status !== 201) {
        putRes = await fetch(uploadUrl, {
          method: 'PUT',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': mimeType || 'application/octet-stream', ...regHeaders },
          body: new Uint8Array(bytes),
        });
      }
      if (putRes.ok || putRes.status === 201) {
        if (isVideo) await new Promise((resolve) => setTimeout(resolve, 4000));
        return assetUrn;
      }
    } catch (ugcAssetErr) {
      console.warn('LinkedIn /v2/assets registerUpload error:', ugcAssetErr);
    }
    return null;
  }

  private async prepareVideo(bytes: Buffer, author: string, token: string): Promise<string | null | PublishResult> {
    const base = 'https://api.linkedin.com/rest/videos';
    const signal = AbortSignal.timeout(110_000);
    const headers = {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      'LinkedIn-Version': process.env.LINKEDIN_API_VERSION || '202610',
      'X-Restli-Protocol-Version': '2.0.0',
    };
    const failure = (code: string, message: string): PublishResult => ({ success: false, errorCode: code, errorMessage: message });
    try {
      const initialized = await fetch(base + '?action=initializeUpload', {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({ initializeUploadRequest: { owner: author, fileSizeBytes: bytes.length, uploadCaptions: false, uploadThumbnail: false } }),
      });
      if ([403, 404, 410].includes(initialized.status)) return null;
      if (!initialized.ok) return failure('LINKEDIN_VIDEO_INIT_' + initialized.status, 'LinkedIn could not initialize video upload.');
      const data = (await initialized.json()).value;
      if (typeof data?.video !== 'string' || !data.video.startsWith('urn:li:video:') || !Array.isArray(data.uploadInstructions)) {
        return failure('LINKEDIN_VIDEO_UPLOAD_INVALID', 'LinkedIn did not return a valid video upload session.');
      }

      const receipts: string[] = [];
      let offset = 0;
      for (const part of data.uploadInstructions) {
        const target = URL.parse(part.uploadUrl);
        const end = Math.min(part.lastByte + 1, bytes.length);
        if (!target || target.protocol !== 'https:' || !/(^|\.)linkedin\.com$/i.test(target.hostname) ||
            !Number.isSafeInteger(end) || part.firstByte !== offset || end <= offset) {
          return failure('LINKEDIN_VIDEO_UPLOAD_INVALID', 'LinkedIn returned invalid video part instructions.');
        }
        const upload = await fetch(target, {
          method: 'PUT',
          redirect: 'error',
          signal,
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Uint8Array(bytes.subarray(offset, end)),
        });
        const etag = upload.headers.get('etag')?.replace(/^"|"$/g, '');
        if (!upload.ok || !etag) return failure('LINKEDIN_VIDEO_PART_' + upload.status, 'LinkedIn could not accept a video part.');
        receipts.push(etag);
        offset = end;
      }
      if (offset !== bytes.length) return failure('LINKEDIN_VIDEO_UPLOAD_INVALID', 'LinkedIn did not receive the complete video.');
      const finalized = await fetch(base + '?action=finalizeUpload', {
        method: 'POST',
        headers,
        signal,
        body: JSON.stringify({ finalizeUploadRequest: { video: data.video, uploadToken: data.uploadToken || '', uploadedPartIds: receipts } }),
      });
      if (!finalized.ok) return failure('LINKEDIN_VIDEO_FINALIZE_' + finalized.status, 'LinkedIn could not finalize video upload.');

      const videoDelays = [0, 600, 1200, 2000, 3000, 4000, 5000, 5000];
      for (let attempt = 0; attempt < videoDelays.length; attempt++) {
        if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, videoDelays[attempt]));
        const response = await fetch(base + '/' + encodeURIComponent(data.video), { headers, signal });
        if (!response.ok) return failure('LINKEDIN_VIDEO_STATUS_' + response.status, 'Could not check LinkedIn video processing.');
        const { status } = await response.json();
        if (status === 'AVAILABLE') return data.video;
        if (status === 'PROCESSING_FAILED') return failure('LINKEDIN_VIDEO_PROCESSING_FAILED', 'LinkedIn rejected this video during encoding.');
      }
      return failure('LINKEDIN_VIDEO_NOT_READY', 'LinkedIn is still processing the video.');
    } catch {
      return failure('LINKEDIN_VIDEO_NOT_READY', 'LinkedIn video preparation did not finish.');
    }
  }

  private publishRejected(status: number): PublishResult {
    return {
      success: false,
      errorCode: 'LINKEDIN_API_' + status,
      errorMessage: status === 403
        ? 'LinkedIn denied publishing access. Reconnect your profile and grant Share on LinkedIn.'
        : 'LinkedIn rejected the post (' + status + ').',
    };
  }

  async publish(request: PublishRequest): Promise<PublishResult> {
    const { text, accessToken, accountId, mediaUrl, mediaType, mediaItems } = request;

    if (!text.trim()) return { success: false, errorCode: 'LINKEDIN_CAPTION_REQUIRED', errorMessage: 'Add text for your LinkedIn post.' };

    if (!accessToken) {
      return {
        success: false,
        errorCode: 'MISSING_ACCESS_TOKEN',
        errorMessage: 'No access token available for LinkedIn publishing.',
        actionRequired: 'Connect or reauthorize your LinkedIn account in Social Accounts.',
      };
    }

    try {
      const authorUrn = accountId.startsWith('urn:li:') ? accountId : `urn:li:person:${accountId}`;
      const apiVersion = process.env.LINKEDIN_API_VERSION || '202610';
      const versionCandidates = [apiVersion, '202610', '202608', '202606', '202601', '202511'].filter(
        (v, idx, arr) => arr.indexOf(v) === idx
      );

      // Multi-image LinkedIn post (2-10 images)
      if (mediaItems && mediaItems.length > 1) {
        const sliced = mediaItems.slice(0, 10);
        const downloaded = await Promise.all(sliced.map((item) => this.downloadMedia(item.url, 'image/jpeg')));
        if (downloaded.some((d) => !d)) {
          return { success: false, errorCode: 'MEDIA_DOWNLOAD_FAILED', errorMessage: 'Could not read all stored LinkedIn images.' };
        }
        const buffers = downloaded as { buffer: Buffer; mimeType: string }[];

        const restResults = await Promise.all(
          buffers.map((item) => this.uploadRestImage(item.buffer, item.mimeType, authorUrn, accessToken, versionCandidates))
        );
        const restUrns = restResults.filter((urn): urn is string => Boolean(urn));

        if (restUrns.length === buffers.length) {
          for (const v of versionCandidates) {
            try {
              const restPostRes = await fetch('https://api.linkedin.com/rest/posts', {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json',
                  'LinkedIn-Version': v,
                  'X-Restli-Protocol-Version': '2.0.0',
                },
                body: JSON.stringify({
                  author: authorUrn,
                  commentary: text,
                  visibility: 'PUBLIC',
                  distribution: {
                    feedDistribution: 'MAIN_FEED',
                    targetEntities: [],
                    thirdPartyDistributionChannels: [],
                  },
                  content: {
                    multiImage: {
                      images: restUrns.map((id, idx) => ({
                        id,
                        altText: sliced[idx]?.altText || request.altText || `${request.title || 'Post image'} ${idx + 1}`,
                      })),
                    },
                  },
                  lifecycleState: 'PUBLISHED',
                  isReshareDisabledByAuthor: false,
                }),
              });
              if (restPostRes.ok) {
                const restUrn = restPostRes.headers.get('x-restli-id') || restPostRes.headers.get('x-linkedin-id') || undefined;
                return {
                  success: true,
                  externalPostId: restUrn,
                  externalPostUrl: restUrn ? `https://www.linkedin.com/feed/update/${restUrn}/` : undefined,
                };
              }
              if (![404, 410, 426].includes(restPostRes.status)) return this.publishRejected(restPostRes.status);
            } catch {
              return { success: false, errorCode: 'LINKEDIN_NETWORK_ERROR', errorMessage: 'LinkedIn submission could not be confirmed.' };
            }
          }
        }

        // Fallback to legacy UGC multi-media
        const assetResults = await Promise.all(
          buffers.map((item) => this.uploadUgcAsset(item.buffer, item.mimeType, false, authorUrn, accessToken))
        );
        const assetUrns = assetResults.filter((urn): urn is string => Boolean(urn));

        if (assetUrns.length !== buffers.length) {
          return {
            success: false,
            errorCode: 'LINKEDIN_MEDIA_UPLOAD_FAILED',
            actionRequired: 'LinkedIn could not accept one or more images. Check image formats and permissions.',
          };
        }

        const ugcRes = await fetch('https://api.linkedin.com/v2/ugcPosts', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            'X-Restli-Protocol-Version': '2.0.0',
          },
          body: JSON.stringify({
            author: authorUrn,
            lifecycleState: 'PUBLISHED',
            specificContent: {
              'com.linkedin.ugc.ShareContent': {
                shareCommentary: { text },
                shareMediaCategory: 'IMAGE',
                media: assetUrns.map((urn, idx) => ({
                  status: 'READY',
                  description: { text: text.substring(0, 100) },
                  media: urn,
                  title: { text: `${request.title || 'SocialSync AI Photo'} ${idx + 1}` },
                })),
              },
            },
            visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
          }),
        });

        if (!ugcRes.ok) {
          const errorJson = await ugcRes.json().catch(() => ({ message: ugcRes.statusText }));
          return {
            success: false,
            errorCode: `LINKEDIN_API_${ugcRes.status}`,
            errorMessage: errorJson.message || `LinkedIn multi-image post creation failed with HTTP status ${ugcRes.status}`,
            rawResponse: errorJson,
          };
        }
        const resData = await ugcRes.json().catch(() => ({}));
        const urn = ugcRes.headers.get('x-restli-id') || resData.id;
        return {
          success: true,
          externalPostId: urn,
          externalPostUrl: urn ? `https://www.linkedin.com/feed/update/${urn}/` : undefined,
          rawResponse: resData,
        };
      }

      // Single media or text-only flow
      const effectiveUrl = mediaItems?.[0]?.url || mediaUrl;
      const isVideo = (mediaItems?.[0]?.type || mediaType) === 'video';
      let mediaBuffer: Buffer | null = null;
      let mimeType = isVideo ? 'video/mp4' : 'image/jpeg';

      if (effectiveUrl) {
        const downloaded = await this.downloadMedia(effectiveUrl, mimeType);
        if (!downloaded) {
          return { success: false, errorCode: 'MEDIA_DOWNLOAD_FAILED', errorMessage: 'Could not read the stored LinkedIn media.' };
        }
        mediaBuffer = downloaded.buffer;
        mimeType = downloaded.mimeType;
      }

      let uploadedRestMediaUrn: string | null = null;
      let uploadedAssetUrn: string | null = null;

      if (mediaBuffer && isVideo) {
        const modernVideo = await this.prepareVideo(mediaBuffer, authorUrn, accessToken);
        if (typeof modernVideo === 'string') uploadedRestMediaUrn = modernVideo;
        else if (modernVideo) return modernVideo;
      }

      if (mediaBuffer && !isVideo) {
        uploadedRestMediaUrn = await this.uploadRestImage(mediaBuffer, mimeType, authorUrn, accessToken, versionCandidates);
      }

      if (mediaBuffer && !uploadedRestMediaUrn) {
        uploadedAssetUrn = await this.uploadUgcAsset(mediaBuffer, mimeType, isVideo, authorUrn, accessToken);
      }

      if (effectiveUrl && !uploadedRestMediaUrn && !uploadedAssetUrn) {
        return {
          success: false,
          errorCode: 'LINKEDIN_MEDIA_UPLOAD_FAILED',
          actionRequired: 'LinkedIn could not accept the media. Check the media format and app permissions.',
        };
      }

      if (uploadedRestMediaUrn) {
        for (const v of versionCandidates) {
          try {
            const restPostRes = await fetch('https://api.linkedin.com/rest/posts', {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
                'LinkedIn-Version': v,
                'X-Restli-Protocol-Version': '2.0.0',
              },
              body: JSON.stringify({
                author: authorUrn,
                commentary: text,
                visibility: 'PUBLIC',
                distribution: {
                  feedDistribution: 'MAIN_FEED',
                  targetEntities: [],
                  thirdPartyDistributionChannels: [],
                },
                content: {
                  media: {
                    title: request.title || 'SocialSync AI Post',
                    id: uploadedRestMediaUrn,
                  },
                },
                lifecycleState: 'PUBLISHED',
                isReshareDisabledByAuthor: false,
              }),
            });

            if (restPostRes.ok) {
              const restUrn = restPostRes.headers.get('x-restli-id') || restPostRes.headers.get('x-linkedin-id') || undefined;
              return {
                success: true,
                externalPostId: restUrn,
                externalPostUrl: restUrn ? `https://www.linkedin.com/feed/update/${restUrn}/` : undefined,
              };
            }
            if (![404, 410, 426].includes(restPostRes.status)) return this.publishRejected(restPostRes.status);
          } catch {
            return { success: false, errorCode: 'LINKEDIN_NETWORK_ERROR', errorMessage: 'LinkedIn submission could not be confirmed.' };
          }
        }
        return {
          success: false,
          errorCode: 'LINKEDIN_API_ERROR',
          actionRequired: 'Check that your LinkedIn app has permission to create posts.',
        };
      }

      const specificContent: any = {
        'com.linkedin.ugc.ShareContent': {
          shareCommentary: { text },
          shareMediaCategory: uploadedAssetUrn ? (isVideo ? 'VIDEO' : 'IMAGE') : 'NONE',
          media: uploadedAssetUrn
            ? [
                {
                  status: 'READY',
                  description: { text: text.substring(0, 100) },
                  media: uploadedAssetUrn,
                  title: { text: request.title || (isVideo ? 'SocialSync AI Video' : 'SocialSync AI Photo') },
                },
              ]
            : undefined,
        },
      };

      const res = await fetch('https://api.linkedin.com/v2/ugcPosts', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          'X-Restli-Protocol-Version': '2.0.0',
        },
        body: JSON.stringify({
          author: authorUrn,
          lifecycleState: 'PUBLISHED',
          specificContent,
          visibility: { 'com.linkedin.ugc.MemberNetworkVisibility': 'PUBLIC' },
        }),
      });

      if (!res.ok) {
        if (!effectiveUrl && [403, 404, 410, 426].includes(res.status)) {
          try {
            for (const v of versionCandidates) {
              const restRes = await fetch('https://api.linkedin.com/rest/posts', {
                method: 'POST',
                headers: {
                  Authorization: `Bearer ${accessToken}`,
                  'Content-Type': 'application/json',
                  'LinkedIn-Version': v,
                  'X-Restli-Protocol-Version': '2.0.0',
                },
                body: JSON.stringify({
                  author: authorUrn,
                  commentary: text,
                  visibility: 'PUBLIC',
                  distribution: {
                    feedDistribution: 'MAIN_FEED',
                    targetEntities: [],
                    thirdPartyDistributionChannels: [],
                  },
                  lifecycleState: 'PUBLISHED',
                  isReshareDisabledByAuthor: false,
                }),
              });

              if (restRes.ok) {
                const restUrn = restRes.headers.get('x-restli-id') || restRes.headers.get('x-linkedin-id') || undefined;
                return {
                  success: true,
                  externalPostId: restUrn,
                  externalPostUrl: restUrn ? `https://www.linkedin.com/feed/update/${restUrn}/` : undefined,
                };
              }
              if (restRes.status !== 426) {
                return {
                  success: false,
                  errorCode: `LINKEDIN_API_${restRes.status}`,
                  actionRequired: 'Reconnect LinkedIn and grant permission to publish to your profile.',
                };
              }
            }
          } catch {
            return { success: false, errorCode: 'LINKEDIN_NETWORK_ERROR', errorMessage: 'LinkedIn submission could not be confirmed.' };
          }
        }

        const errorJson = await res.json().catch(() => ({ message: res.statusText }));
        return {
          success: false,
          errorCode: `LINKEDIN_API_${res.status}`,
          errorMessage: errorJson.message || `LinkedIn post creation failed with HTTP status ${res.status}`,
          actionRequired:
            res.status === 401
              ? 'LinkedIn token expired. Please re-authenticate your LinkedIn account.'
              : 'Verify LinkedIn app permissions (w_member_social).',
          rawResponse: errorJson,
        };
      }

      const resData = await res.json().catch(() => ({}));
      const urn = res.headers.get('x-restli-id') || resData.id;
      return {
        success: true,
        externalPostId: urn,
        externalPostUrl: urn ? `https://www.linkedin.com/feed/update/${urn}/` : undefined,
        rawResponse: resData,
      };
    } catch (error: any) {
      return {
        success: false,
        errorCode: 'LINKEDIN_NETWORK_ERROR',
        errorMessage: error.message || 'Network exception during LinkedIn publishing.',
      };
    }
  }
}
