import { SocialPlatform } from '@/types';

export interface OAuthUrlParams {
  instagramLogin?: boolean;
  userId: string;
  redirectUri: string;
  state: string;
}

export interface OAuthAccountOption {
  accessToken: string;
  refreshToken?: string;
  expiresInSeconds?: number;
  externalAccountId: string;
  accountName: string;
  accountHandle?: string;
  avatarUrl?: string;
  grantedScopes: string[];
  rawMetadata?: Record<string, any>;
}

export interface OAuthTokenResult extends OAuthAccountOption {
  additionalAccounts?: OAuthAccountOption[];
}

export interface PublishMediaItem {
  url: string;
  type: 'image' | 'video';
  mimeType?: string;
  altText?: string;
}

export interface PublishRequest {
  text: string;
  title?: string;
  mediaUrl?: string;
  mediaType?: 'image' | 'video';
  mediaMimeType?: string;
  mediaItems?: PublishMediaItem[];
  tags?: string[];
  youtubePrivacy?: 'private' | 'unlisted' | 'public';
  altText?: string;
  accessToken: string;
  accountId: string;
  metadata?: Record<string, any>;
  onInstagramSubmit?: (containerId: string) => Promise<void>;
}

export interface PublishResult {
  success: boolean;
  processing?: boolean;
  externalPostId?: string;
  externalPostUrl?: string;
  errorCode?: string;
  errorMessage?: string;
  actionRequired?: string;
  rawResponse?: any;
}

export interface PlatformAdapter {
  platform: SocialPlatform;
  getAuthorizationUrl(params: OAuthUrlParams): string;
  exchangeCodeForToken(code: string, redirectUri: string, options?: { facebookPageId?: string; instagramLogin?: boolean }): Promise<OAuthTokenResult>;
  refreshAccessToken?(refreshToken: string, metadata?: Record<string, unknown>): Promise<{ accessToken: string; expiresInSeconds?: number; refreshToken?: string }>;
  publish(request: PublishRequest): Promise<PublishResult>;
  validateToken(accessToken: string, accountId: string, metadata?: Record<string, any>): Promise<boolean>;
}
