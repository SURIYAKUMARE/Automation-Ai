import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getPlatformAdapter } from '@/integrations';
import { LinkedInOAuthError } from '@/integrations/linkedin/linkedin.adapter';
import { FacebookOAuthError } from '@/integrations/facebook/facebook.adapter';
import { getDirectInstagramOAuthConfig, getInstagramOAuthConfig, InstagramOAuthError } from '@/integrations/instagram/instagram.adapter';
import { getSessionUser } from '@/lib/auth/session';
import { matchesOAuthState, newOAuthState, oauthCookieOptions } from '@/lib/auth/oauth-state';
import { encryptToken } from '@/lib/security/encryption';
import { createAdminClient } from '@/lib/supabase/admin';
import { getCanonicalAppOrigin } from '@/lib/auth/canonical-origin';
import { getYouTubeOAuthConfig } from '@/lib/auth/google-config';
import { SocialPlatform } from '@/types';

export const socialPlatforms = ['facebook', 'instagram', 'linkedin', 'youtube'] as const;
const accountIdSchema = z.uuid();
const facebookPageIdSchema = z.string().regex(/^\d{5,30}$/);

const credentials: Record<SocialPlatform, readonly (string | undefined)[]> = {
  get facebook() { return [process.env.META_APP_ID, process.env.META_APP_SECRET]; },
  get instagram() { const config = getInstagramOAuthConfig(); return [config?.appId, config?.appSecret]; },
  get linkedin() { return [process.env.LINKEDIN_CLIENT_ID, process.env.LINKEDIN_CLIENT_SECRET]; },
  get youtube() { const config = getYouTubeOAuthConfig(); return [config?.clientId, config?.clientSecret]; },
};

export function providerConfigured(platform: SocialPlatform) {
  return (platform === 'instagram' && directInstagramConfigured()) || usableCredentials(credentials[platform]);
}

function usableCredentials(values: readonly (string | undefined)[]) {
  return values.every((value) => value?.trim() && !/(?:placeholder|your[-_]|mock[-_]|example)/i.test(value));
}

function directInstagramConfigured() {
  const config = getDirectInstagramOAuthConfig();
  return Boolean(config && usableCredentials([config.appId, config.appSecret]));
}

function appOrigin(req: NextRequest) {
  return getCanonicalAppOrigin(req);
}

export async function authorizeSocial(req: NextRequest, platform: SocialPlatform) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in to connect an account' }, { status: 401 });
  const returnUrl = new URL('/dashboard/accounts', appOrigin(req));
  if (!providerConfigured(platform)) {
    returnUrl.searchParams.set('error', 'The workspace administrator needs to configure ' + platform + ' OAuth.');
    return NextResponse.redirect(returnUrl);
  }
  try {
    const requested = platform === 'instagram' ? req.nextUrl.searchParams.get('accountId') : null;
    const requestedPage = platform === 'instagram' ? req.nextUrl.searchParams.get('pageId') : null;
    let accountId: string | undefined;
    let pageId: string | undefined;
    let instagramLogin = platform === 'instagram' && directInstagramConfigured();
    if (requested !== null) {
      const parsed = accountIdSchema.safeParse(requested);
      const { data: account, error } = parsed.success
        ? await createAdminClient().from('social_accounts').select('id, metadata')
          .eq('id', parsed.data).eq('user_id', user.id).eq('platform', platform).maybeSingle()
        : { data: null, error: null };
      if (error || !account) {
        returnUrl.searchParams.set('error', 'This Instagram connection is unavailable in your workspace.');
        return NextResponse.redirect(returnUrl);
      }
      accountId = account.id;
      instagramLogin = account.metadata?.apiHost === 'graph.instagram.com';
    }
    if (requestedPage !== null) {
      const parsed = facebookPageIdSchema.safeParse(requestedPage);
      const { data: page, error } = parsed.success && accountId && !instagramLogin
        ? await createAdminClient().from('social_accounts').select('id')
          .eq('external_account_id', parsed.data).eq('user_id', user.id).eq('platform', 'facebook')
          .eq('status', 'active').maybeSingle()
        : { data: null, error: null };
      if (error || !page || !parsed.success) {
        returnUrl.searchParams.set('error', 'This Facebook Page is unavailable in your SocialFlow workspace.');
        return NextResponse.redirect(returnUrl);
      }
      pageId = parsed.data;
    }
    const state = newOAuthState();
    const redirectUri = appOrigin(req) + '/api/oauth/' + platform + '/callback';
    const response = NextResponse.redirect(getPlatformAdapter(platform).getAuthorizationUrl({
      state, redirectUri, userId: user.id, instagramLogin,
    }));
    response.cookies.set('socialflow_oauth_' + platform, [user.id, state, accountId ?? '', pageId ?? '', instagramLogin ? 'direct' : ''].join(':'), oauthCookieOptions);
    return response;
  } catch {
    returnUrl.searchParams.set('error', 'Could not start the connection. Ask the workspace administrator to check the provider settings.');
    return NextResponse.redirect(returnUrl);
  }
}

export async function completeSocial(req: NextRequest, platform: SocialPlatform) {
  const url = new URL('/dashboard/accounts', appOrigin(req));
  const cookie = 'socialflow_oauth_' + platform;
  const user = await getSessionUser(req);
  const [owner, expected, accountId, pageId, loginMode] = (req.cookies.get(cookie)?.value || '').split(':');
  let message = 'Could not connect ' + platform + '. Check the account eligibility and permissions, then try again.';
  try {
    const code = req.nextUrl.searchParams.get('code');
    const state = req.nextUrl.searchParams.get('state');
    if (!user || owner !== user.id || !matchesOAuthState(state, expected)) {
      message = 'This connection request no longer matches your session. Start again from Social accounts.';
      throw new Error('Invalid connection request');
    }
    if (req.nextUrl.searchParams.has('error') || !code) {
      message = 'The provider did not authorize this connection. Check the requested permissions and try again.';
      throw new Error('Unsuccessful provider consent');
    }

    const redirectUri = appOrigin(req) + '/api/oauth/' + platform + '/callback';
    const adapter = getPlatformAdapter(platform);
    const token = await adapter.exchangeCodeForToken(code, redirectUri, {
      instagramLogin: platform === 'instagram' && loginMode === 'direct',
      facebookPageId: platform === 'instagram' && facebookPageIdSchema.safeParse(pageId).success ? pageId : undefined,
    });

    message = 'Could not save the connected account. Please try again.';
    const db = createAdminClient();
    const { error: profileError } = await db.from('profiles').upsert({
      id: user.id,
      email: user.email,
      full_name: user.name || user.email.split('@')[0],
      avatar_url: user.avatarUrl || null,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'id', ignoreDuplicates: true });
    if (profileError) throw profileError;

    const accountsToSave = [
      token,
      ...(token.additionalAccounts || []).map((extra) => ({
        accessToken: extra.accessToken,
        refreshToken: extra.refreshToken ?? token.refreshToken,
        expiresInSeconds: extra.expiresInSeconds ?? token.expiresInSeconds,
        externalAccountId: extra.externalAccountId,
        accountName: extra.accountName,
        accountHandle: extra.accountHandle,
        avatarUrl: extra.avatarUrl,
        grantedScopes: extra.grantedScopes ?? token.grantedScopes,
        rawMetadata: extra.rawMetadata,
      })),
    ];

    let selectedAccounts = accountsToSave;
    if (platform === 'instagram' && accountId) {
      const { data: destination, error } = await db.from('social_accounts').select('external_account_id')
        .eq('id', accountId).eq('user_id', user.id).eq('platform', platform).maybeSingle();
      if (error) throw error;
      const selected = destination && accountsToSave.find((item) => item.externalAccountId === destination.external_account_id);
      if (!selected) {
        message = 'Instagram returned a different account. Sign in to the exact account you selected for reconnection.';
        throw new Error('Instagram destination mismatch');
      }
      if (!await adapter.validateToken(selected.accessToken, selected.externalAccountId, selected.rawMetadata)) {
        message = 'Meta did not verify the Instagram connection. Check access to the linked Facebook Page and try again.';
        throw new Error('Instagram authorization could not be verified');
      }
      selectedAccounts = [selected];
    }

    const nowIso = new Date().toISOString();
    for (const item of selectedAccounts) {
      const { error } = await db.from('social_accounts').upsert({
        user_id: user.id,
        platform,
        external_account_id: item.externalAccountId,
        account_name: item.accountName,
        account_handle: item.accountHandle ?? null,
        avatar_url: item.avatarUrl ?? null,
        granted_scopes: item.grantedScopes,
        encrypted_access_token: encryptToken(item.accessToken),
        ...(item.refreshToken ? { encrypted_refresh_token: encryptToken(item.refreshToken) }
          : platform === 'youtube' ? {} : { encrypted_refresh_token: null }),
        token_expires_at: item.expiresInSeconds ? new Date(Date.now() + item.expiresInSeconds * 1000).toISOString() : null,
        status: 'active',
        metadata: item.rawMetadata ?? {},
        last_validated_at: nowIso,
        updated_at: nowIso,
      }, { onConflict: 'user_id,platform,external_account_id' });
      if (error) throw error;
    }

    url.searchParams.set('connected', platform);
  } catch (error) {
    if (platform === 'facebook' && error instanceof FacebookOAuthError) message = error.message;
    if (platform === 'linkedin' && error instanceof LinkedInOAuthError) message = error.message;
    if (platform === 'instagram' && error instanceof InstagramOAuthError) {
      message = error.message;
      console.warn('Instagram OAuth failed', { stage: error.stage, providerCode: error.providerCode });
    }
    url.searchParams.set('error', message);
    if (platform === 'instagram' && accountIdSchema.safeParse(accountId).success) {
      url.searchParams.set('reconnectInstagram', accountId);
      if (facebookPageIdSchema.safeParse(pageId).success) url.searchParams.set('reconnectPage', pageId);
    }
  }
  const response = NextResponse.redirect(url);
  response.cookies.delete(cookie);
  return response;
}
