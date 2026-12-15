import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAccountAccessToken } from '@/lib/publishing/engine';
import { instagramGraphBase } from '@/lib/publishing/instagram-receipt';
import { getSessionUser } from '@/lib/auth/session';

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser(req);
    if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    const userId = user.id;

    const supabase = createAdminClient();
    const { data: account } = await supabase
      .from('social_accounts')
      .select('*')
      .eq('user_id', userId)
      .eq('platform', 'instagram')
      .eq('status', 'active')
      .order('created_at', { ascending: false }).order('id').limit(1).maybeSingle();

    if (!account) {
      return NextResponse.json({
        connected: false,
        error: 'Instagram account not connected',
        profile: null,
      });
    }

    try {
      const accessToken = await getAccountAccessToken(supabase, account);
      const direct = account.metadata?.apiHost === 'graph.instagram.com';
      const igId = direct ? 'me' : encodeURIComponent(account.external_account_id);
      const fields = direct
        ? 'user_id,username,name,followers_count,follows_count,media_count,profile_picture_url'
        : 'id,username,name,biography,followers_count,follows_count,media_count,profile_picture_url';

      const res = await fetch(
        `${instagramGraphBase(account.metadata)}/${igId}?fields=${fields}`,
        { headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(10_000) }
      );

      if (res.ok) {
        const payload = await res.json();
        const profileData = payload.data?.[0] ?? payload;
        return NextResponse.json({
          connected: true,
          profile: { ...profileData, id: direct ? profileData.user_id : profileData.id },
        });
      }
    } catch {
      // Fallback to stored profile metadata
    }

    return NextResponse.json({
      connected: true,
      profile: {
        id: account.external_account_id,
        username: account.account_handle?.replace(/^@/, '') ?? null,
        name: account.account_name,
        profile_picture_url: account.avatar_url,
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
