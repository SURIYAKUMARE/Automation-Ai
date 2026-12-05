import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { getSessionUser } from '@/lib/auth/session';
import { providerConfigured, socialPlatforms } from '@/lib/auth/social-oauth';
import { createAdminClient } from '@/lib/supabase/admin';
import { platformSchema, postIdSchema } from '@/lib/publishing/campaign';
import { getPlatformAdapter } from '@/integrations';
import { getAccountAccessToken } from '@/lib/publishing/engine';

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  try {
    const db = createAdminClient();
    const { data, error } = await db.from('social_accounts')
      .select('id,platform,external_account_id,account_name,account_handle,avatar_url,granted_scopes,token_expires_at,status,last_validated_at')
      .eq('user_id', user.id).neq('status', 'revoked').order('created_at', { ascending: false });
    if (error) throw error;

    const accounts = (data || []).map((account) => ({
      ...account,
      expires_in_days: account.token_expires_at ? Math.max(0, Math.ceil((Date.parse(account.token_expires_at) - Date.now()) / 86_400_000)) : null,
    }));
    const oauthConfigured = Object.fromEntries(socialPlatforms.map((p) => [p, providerConfigured(p)]));
    return NextResponse.json({ success: true, accounts, total: accounts.length, oauthConfigured });
  } catch {
    return NextResponse.json({ error: 'Could not load connected accounts' }, { status: 503 });
  }
}

const ConnectTokenSchema = z.object({
  platform: platformSchema,
  accessToken: z.string().trim().min(3, 'Access token is required'),
  refreshToken: z.string().trim().optional(),
  pageId: z.string().trim().optional(),
  accountName: z.string().trim().optional(),
  accountHandle: z.string().trim().optional(),
});

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  const rawBody = await req.json().catch(() => null);

  // Flow A: Verify existing account
  if (rawBody?.accountId) {
    const id = postIdSchema.safeParse(rawBody.accountId);
    if (!id.success) return NextResponse.json({ error: 'Choose an account to check' }, { status: 400 });
    try {
      const db = createAdminClient();
      const { data: account, error } = await db.from('social_accounts')
        .select('id,user_id,platform,status,external_account_id,encrypted_access_token,encrypted_refresh_token,token_expires_at,metadata')
        .eq('id', id.data).eq('user_id', user.id).eq('status', 'active').maybeSingle();
      if (error) throw error;
      if (!account) return NextResponse.json({ error: 'Connected account unavailable' }, { status: 404 });
      const token = await getAccountAccessToken(db, account);
      const valid = token && await getPlatformAdapter(account.platform).validateToken(token, account.external_account_id, account.metadata);
      if (!valid) return NextResponse.json({ error: 'The provider could not verify this connection. Reconnect the account and try again.' }, { status: 409 });
      const now = new Date().toISOString();
      const saved = await db.from('social_accounts').update({ last_validated_at: now })
        .eq('id', id.data).eq('user_id', user.id).eq('status', 'active').select('id').maybeSingle();
      if (saved.error) throw saved.error;
      if (!saved.data) return NextResponse.json({ error: 'Connected account unavailable' }, { status: 404 });
      return NextResponse.json({ success: true, lastValidatedAt: now });
    } catch {
      return NextResponse.json({ error: 'Could not verify the connection. Try again or reconnect the account.' }, { status: 503 });
    }
  }

  // Flow B: Connect new account with access token
  const input = ConnectTokenSchema.safeParse(rawBody);
  if (!input.success) {
    return NextResponse.json({ error: 'Invalid payload. Platform and access token are required.' }, { status: 400 });
  }

  const { platform, accessToken } = input.data;

  try {
    type AccountToUpsert = {
      externalAccountId: string;
      accountName: string;
      accountHandle: string;
      avatarUrl: string | null;
      grantedScopes: string[];
      accessToken: string;
      refreshToken?: string;
      metadata: Record<string, any>;
    };
    const accountsToUpsert: AccountToUpsert[] = [];

    if (platform === 'instagram' || platform === 'facebook') {
      const version = process.env.META_GRAPH_VERSION || 'v23.0';
      const graph = 'https://graph.facebook.com/' + version;
      const headers = { Authorization: 'Bearer ' + accessToken };
      const fields = 'id,name,access_token,picture,instagram_business_account{id,username,name,profile_picture_url}';
      type Profile = { id: string; name?: string; username?: string; profile_picture_url?: string };
      type Page = {
        id: string;
        name: string;
        category?: string;
        access_token?: string;
        picture?: { data?: { url?: string } };
        instagram_business_account?: Profile;
      };

      const response = await fetch(graph + '/me/accounts?fields=' + fields, { headers });
      const result = response.ok ? await response.json() : {};
      const pages: Page[] = Array.isArray(result.data) ? result.data : [];

      let skipPermissionsCheck = false;
      if (platform === 'facebook') {
        const filteredPages = pages.filter((item) => item.access_token && (!input.data.pageId || item.id === input.data.pageId));
        if (filteredPages.length > 0) {
          for (const page of filteredPages) {
            accountsToUpsert.push({
              externalAccountId: page.id,
              accountName: page.name,
              accountHandle: page.name,
              avatarUrl: page.picture?.data?.url || null,
              grantedScopes: ['pages_manage_posts', 'pages_read_engagement'],
              accessToken: page.access_token || accessToken,
              metadata: { source: 'user_token_pages' },
            });
          }
        } else {
          // Support pasting a Facebook Page Access Token directly
          const direct = await fetch(graph + '/me?fields=id,name,category,picture', { headers });
          const profile = direct.ok ? await direct.json() : null;
          if (profile?.id && profile?.name && (profile.category || input.data.pageId)) {
            if (!input.data.pageId || profile.id === input.data.pageId) {
              skipPermissionsCheck = Boolean(profile.category);
              accountsToUpsert.push({
                externalAccountId: profile.id,
                accountName: profile.name,
                accountHandle: profile.name,
                avatarUrl: profile.picture?.data?.url || null,
                grantedScopes: ['pages_manage_posts', 'pages_read_engagement'],
                accessToken,
                metadata: { source: 'page_token_direct' },
              });
            }
          }
        }
        if (accountsToUpsert.length === 0) {
          return NextResponse.json({
            error: 'No managed Facebook Page found. Pass a Facebook User Token with pages_manage_posts or a direct Page Access Token.',
          }, { status: 422 });
        }
      } else {
        // 1) User token with pages -> instagram_business_account
        const igPages = pages.filter((item) => item.instagram_business_account?.id && (!input.data.pageId || item.id === input.data.pageId));
        for (const page of igPages) {
          const ig = page.instagram_business_account!;
          const uname = ig.username || ig.name || ig.id;
          accountsToUpsert.push({
            externalAccountId: ig.id,
            accountName: ig.name || uname,
            accountHandle: uname.startsWith('@') ? uname : '@' + uname,
            avatarUrl: ig.profile_picture_url || null,
            grantedScopes: ['instagram_content_publish', 'instagram_basic'],
            accessToken,
            metadata: { pageId: page.id, apiHost: 'graph.facebook.com' },
          });
        }

        // 2) User token -> assigned_instagram_accounts
        if (accountsToUpsert.length === 0 && !input.data.pageId) {
          const assigned = await fetch(graph + '/me/assigned_instagram_accounts?fields=id,username,name,profile_picture_url', { headers });
          if (assigned.ok) {
            const rows: Profile[] = (await assigned.json()).data || [];
            for (const ig of rows) {
              if (!ig?.id) continue;
              const uname = ig.username || ig.name || ig.id;
              accountsToUpsert.push({
                externalAccountId: ig.id,
                accountName: ig.name || uname,
                accountHandle: uname.startsWith('@') ? uname : '@' + uname,
                avatarUrl: ig.profile_picture_url || null,
                grantedScopes: ['instagram_content_publish', 'instagram_basic'],
                accessToken,
                metadata: { apiHost: 'graph.facebook.com' },
              });
            }
          }
        }

        // 3) Direct Page Access Token linked to an Instagram Business Account
        if (accountsToUpsert.length === 0) {
          const directPage = await fetch(
            graph + '/me?fields=id,name,category,instagram_business_account{id,username,name,profile_picture_url}',
            { headers }
          );
          if (directPage.ok) {
            const pageData = (await directPage.json()) as Page;
            const ig = pageData.instagram_business_account;
            if (ig?.id && (!input.data.pageId || pageData.id === input.data.pageId)) {
              skipPermissionsCheck = true;
              const uname = ig.username || ig.name || ig.id;
              accountsToUpsert.push({
                externalAccountId: ig.id,
                accountName: ig.name || uname,
                accountHandle: uname.startsWith('@') ? uname : '@' + uname,
                avatarUrl: ig.profile_picture_url || null,
                grantedScopes: ['instagram_content_publish', 'instagram_basic'],
                accessToken,
                metadata: { pageId: pageData.id, apiHost: 'graph.facebook.com', source: 'page_token_direct' },
              });
            }
          }
        }

        // 4) Instagram API with Instagram Login token (graph.instagram.com)
        if (accountsToUpsert.length === 0) {
          let igMeRes = await fetch(
            `https://graph.instagram.com/${version}/me?fields=user_id,username,name,profile_picture_url,account_type`,
            { headers }
          ).catch(() => null);
          if (igMeRes && !igMeRes.ok) {
            igMeRes = await fetch('https://graph.instagram.com/me?fields=id,username,account_type', { headers }).catch(() => null);
          }
          if (igMeRes?.ok) {
            const igMe = await igMeRes.json();
            const igId = igMe.user_id || igMe.id;
            if (igId && igMe.username) {
              skipPermissionsCheck = true;
              const uname = String(igMe.username);
              accountsToUpsert.push({
                externalAccountId: String(igId),
                accountName: igMe.name || uname,
                accountHandle: uname.startsWith('@') ? uname : '@' + uname,
                avatarUrl: igMe.profile_picture_url || null,
                grantedScopes: ['instagram_business_basic', 'instagram_business_content_publish'],
                accessToken,
                metadata: { apiHost: 'graph.instagram.com', accountType: igMe.account_type || 'BUSINESS' },
              });
            }
          }
        }

        if (accountsToUpsert.length === 0) {
          return NextResponse.json({
            error: 'No professional Instagram account found. Ensure your Instagram Business/Creator account is linked to a Facebook Page, or paste an Instagram Business Login token.',
          }, { status: 422 });
        }
      }

      if (!skipPermissionsCheck) {
        const required = platform === 'facebook' ? ['pages_manage_posts'] : ['instagram_content_publish'];
        const permissions = await fetch(graph + '/me/permissions', { headers });
        const rows = permissions.ok ? (await permissions.json()).data : [];
        const granted = Array.isArray(rows)
          ? rows.filter((r: { status: string }) => r.status === 'granted').map((r: { permission: string }) => r.permission)
          : [];
        if (!required.every((scope) => granted.includes(scope))) {
          return NextResponse.json({
            error: `Missing required ${required.join(', ')} permission on this Meta token.`,
          }, { status: 422 });
        }
        accountsToUpsert.forEach((item) => { item.grantedScopes = granted; });
      }
    } else if (platform === 'linkedin') {
      const liRes = await fetch('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (liRes.ok) {
        const liData = await liRes.json();
        accountsToUpsert.push({
          externalAccountId: liData.sub,
          accountName: liData.name || 'LinkedIn Member',
          accountHandle: liData.email || `@${liData.name || 'linkedin'}`,
          avatarUrl: liData.picture || null,
          grantedScopes: ['openid', 'profile', 'email', 'w_member_social'],
          accessToken,
          metadata: liData,
        });
      } else {
        const meRes = await fetch('https://api.linkedin.com/v2/me', {
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (!meRes.ok) {
          return NextResponse.json({ error: 'Invalid LinkedIn access token or expired session.' }, { status: 400 });
        }
        const meData = await meRes.json();
        const fullName = [meData.localizedFirstName, meData.localizedLastName].filter(Boolean).join(' ') || 'LinkedIn Member';
        accountsToUpsert.push({
          externalAccountId: meData.id,
          accountName: fullName,
          accountHandle: `@${fullName.replace(/\s+/g, '').toLowerCase()}`,
          avatarUrl: null,
          grantedScopes: ['w_member_social'],
          accessToken,
          metadata: meData,
        });
      }
    } else if (platform === 'youtube') {
      let resolvedToken = accessToken;
      let refreshTokenToSave = input.data.refreshToken;
      let customClientId: string | undefined;
      let customClientSecret: string | undefined;

      if (accessToken.startsWith('{') && accessToken.endsWith('}')) {
        try {
          const parsed = JSON.parse(accessToken);
          if (parsed.access_token) resolvedToken = parsed.access_token;
          if (parsed.refresh_token) refreshTokenToSave = parsed.refresh_token;
          if (parsed.client_id) customClientId = parsed.client_id;
          if (parsed.client_secret) customClientSecret = parsed.client_secret;
        } catch {}
      }

      const ytRes = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', {
        headers: { Authorization: `Bearer ${resolvedToken}` },
      });
      if (!ytRes.ok) {
        return NextResponse.json({ error: 'Invalid Google / YouTube access token or missing YouTube scope (https://www.googleapis.com/auth/youtube.upload).' }, { status: 400 });
      }
      const ytData = await ytRes.json();
      if (!ytData.items || ytData.items.length === 0) {
        return NextResponse.json({ error: 'No YouTube channel found for this Google account.' }, { status: 400 });
      }
      for (const channel of ytData.items) {
        accountsToUpsert.push({
          externalAccountId: channel.id,
          accountName: channel.snippet?.title || 'YouTube Channel',
          accountHandle: channel.snippet?.customUrl || `@${channel.snippet?.title || channel.id}`,
          avatarUrl: channel.snippet?.thumbnails?.default?.url || null,
          grantedScopes: ['youtube.upload', 'youtube.readonly'],
          accessToken: resolvedToken,
          refreshToken: refreshTokenToSave,
          metadata: {
            ...channel,
            ...(customClientId ? { clientId: customClientId } : {}),
            ...(customClientSecret ? { clientSecret: customClientSecret } : {}),
          },
        });
      }
    }

    const { encryptToken } = await import('@/lib/security/encryption');
    const db = createAdminClient();
    const nowIso = new Date().toISOString();

    await db.from('profiles').upsert({
      id: user.id,
      email: user.email,
      full_name: user.name || user.email.split('@')[0],
      avatar_url: user.avatarUrl || null,
      updated_at: nowIso,
    }, { onConflict: 'id', ignoreDuplicates: true });

    const { data: savedAccounts, error: saveError } = await db.from('social_accounts').upsert(
      accountsToUpsert.map((item) => ({
        user_id: user.id,
        platform,
        external_account_id: item.externalAccountId,
        account_name: item.accountName,
        account_handle: item.accountHandle,
        avatar_url: item.avatarUrl,
        granted_scopes: item.grantedScopes,
        encrypted_access_token: encryptToken(item.accessToken),
        ...(item.refreshToken ? { encrypted_refresh_token: encryptToken(item.refreshToken) } : {}),
        token_expires_at: platform === 'youtube'
          ? new Date(Date.now() + 3600 * 1000).toISOString()
          : null,
        status: 'active',
        metadata: item.metadata,
        last_validated_at: nowIso,
        updated_at: nowIso,
      })),
      { onConflict: 'user_id,platform,external_account_id' }
    ).select();

    if (saveError || !savedAccounts?.length) {
      console.error('Error saving account via token:', saveError);
      return NextResponse.json({ error: 'Failed to save connected account: ' + (saveError?.message || 'Unknown error') }, { status: 500 });
    }

    const primarySaved = savedAccounts[0];
    return NextResponse.json({
      success: true,
      accountsConnected: savedAccounts.length,
      account: {
        id: primarySaved.id,
        platform: primarySaved.platform,
        accountName: primarySaved.account_name,
        accountHandle: primarySaved.account_handle,
        avatarUrl: primarySaved.avatar_url,
        status: primarySaved.status,
      },
    });
  } catch (err: any) {
    console.error('Failed to connect token:', err);
    return NextResponse.json({ error: err.message || 'Token connection failed' }, { status: 500 });
  }
}

const Disconnect = z.object({ accountId: postIdSchema.optional(), platform: platformSchema.optional() })
  .refine((body) => Boolean(body.accountId || body.platform));

export async function DELETE(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  const input = Disconnect.safeParse(await req.json().catch(() => null));
  if (!input.success) return NextResponse.json({ error: 'Choose an account to disconnect' }, { status: 400 });
  try {
    let query = createAdminClient().from('social_accounts').update({
      status: 'revoked', encrypted_access_token: '', encrypted_refresh_token: null, updated_at: new Date().toISOString(),
    }).eq('user_id', user.id).neq('status', 'revoked');
    if (input.data.accountId) query = query.eq('id', input.data.accountId);
    if (input.data.platform) query = query.eq('platform', input.data.platform);
    const { data, error } = await query.select('id');
    if (error) throw error;
    if (!data.length) return NextResponse.json({ error: 'Connected account unavailable' }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch {
    return NextResponse.json({ error: 'Could not disconnect the account' }, { status: 503 });
  }
}
