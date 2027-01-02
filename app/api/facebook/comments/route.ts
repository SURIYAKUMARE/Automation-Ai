import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/security/encryption';
import { getSessionUser } from '@/lib/auth/session';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const postId = searchParams.get('postId');

    if (!postId || !/^\d+(?:_\d+)?$/.test(postId)) {
      return NextResponse.json({ error: 'Invalid or missing postId parameter' }, { status: 400 });
    }

    const user = await getSessionUser(req);
    if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

    const supabase = createAdminClient();
    const { data: account } = await supabase
      .from('social_accounts')
      .select('id,encrypted_access_token')
      .eq('user_id', user.id)
      .eq('platform', 'facebook')
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .order('id')
      .limit(1)
      .maybeSingle();

    if (!account) {
      return NextResponse.json({ comments: [] });
    }

    const version = process.env.META_GRAPH_VERSION || 'v23.0';
    try {
      const accessToken = decryptToken(account.encrypted_access_token);
      const res = await fetch(
        `https://graph.facebook.com/${version}/${encodeURIComponent(postId)}/comments?fields=id,message,created_time,from,like_count`,
        { headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(10_000) }
      );
      if (res.ok) {
        const data = await res.json();
        return NextResponse.json({ comments: data.data || [] });
      }
    } catch {
      // Return empty if API error
    }

    return NextResponse.json({ comments: [] });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
