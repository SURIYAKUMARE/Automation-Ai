import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { getAccountAccessToken } from '@/lib/publishing/engine';
import { instagramGraphBase } from '@/lib/publishing/instagram-receipt';
import { getSessionUser } from '@/lib/auth/session';

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const mediaId = searchParams.get('mediaId');

    if (!mediaId || !/^\d+$/.test(mediaId)) {
      return NextResponse.json({ error: 'Missing required mediaId parameter' }, { status: 400 });
    }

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
      return NextResponse.json({ comments: [] });
    }

    try {
      const accessToken = await getAccountAccessToken(supabase, account);
      const res = await fetch(
        `${instagramGraphBase(account.metadata)}/${mediaId}/comments?fields=id,text,timestamp,username,like_count`,
        { headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(10_000) }
      );
      if (res.ok) {
        const data = await res.json();
        return NextResponse.json({ comments: data.data || [] });
      }
    } catch {
      // Return empty if API call fails
    }

    return NextResponse.json({
      comments: [],
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

const PostReplySchema = z.object({
  commentId: z.string().regex(/^\d+$/),
  message: z.string().min(1),
});

export async function POST(req: NextRequest) {
  try {
    const json = await req.json();
    const parsed = PostReplySchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid reply data' }, { status: 400 });
    }

    const { commentId, message } = parsed.data;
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
      return NextResponse.json({ error: 'Instagram account not connected' }, { status: 400 });
    }

    const accessToken = await getAccountAccessToken(supabase, account);
    const res = await fetch(`${instagramGraphBase(account.metadata)}/${commentId}/replies`, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ message }),
      signal: AbortSignal.timeout(10_000),
    });

    if (!res.ok) {
      return NextResponse.json({ error: 'Instagram could not post this reply. Check account permissions and try again.' }, { status: 502 });
    }

    const data = await res.json();
    return NextResponse.json({ success: true, replyId: data.id });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
