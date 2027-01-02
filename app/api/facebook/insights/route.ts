import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/security/encryption';
import { getSessionUser } from '@/lib/auth/session';

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser(req);
    if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

    const supabase = createAdminClient();
    const { data: account } = await supabase
      .from('social_accounts')
      .select('id,external_account_id,encrypted_access_token')
      .eq('user_id', user.id)
      .eq('platform', 'facebook')
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .order('id')
      .limit(1)
      .maybeSingle();

    if (!account) {
      return NextResponse.json({ connected: false, insights: null });
    }

    const version = process.env.META_GRAPH_VERSION || 'v23.0';
    try {
      const accessToken = decryptToken(account.encrypted_access_token);
      const pageId = encodeURIComponent(account.external_account_id);
      const res = await fetch(
        `https://graph.facebook.com/${version}/${pageId}/insights?metric=page_views_total,page_post_engagements&period=day`,
        { headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(10_000) }
      );

      if (res.ok) {
        const data = await res.json();
        return NextResponse.json({ connected: true, insights: data.data || [] });
      }
    } catch {
      // Return honest unavailable status below
    }

    return NextResponse.json(
      { connected: true, insights: null, error: 'Facebook insights are unavailable for this connection.' },
      { status: 502 }
    );
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
