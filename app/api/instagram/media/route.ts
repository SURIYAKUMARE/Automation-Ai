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
        media: [],
      });
    }

    try {
      const accessToken = await getAccountAccessToken(supabase, account);
      const igId = account.external_account_id;

      const res = await fetch(
        `${instagramGraphBase(account.metadata)}/${igId}/media?fields=id,caption,media_type,media_url,permalink,timestamp,like_count,comments_count`,
        { headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(10_000) }
      );

      if (res.ok) {
        const data = await res.json();
        return NextResponse.json({
          connected: true,
          media: data.data || [],
        });
      }
    } catch {
      // Return empty if API call fails
    }

    return NextResponse.json({
      connected: true,
      media: [],
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
