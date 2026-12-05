import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth/session';
import { manageCampaign, postIdSchema } from '@/lib/publishing/campaign';
import { createAdminClient } from '@/lib/supabase/admin';
import { dispatchCampaign } from '@/lib/publishing/engine';

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  const input = postIdSchema.safeParse((await req.json().catch(() => null))?.postId);
  if (!input.success) return NextResponse.json({ error: 'Invalid post ID' }, { status: 400 });

  const db = createAdminClient();
  const { data: post } = await db.from('posts').select('id, status, user_id').eq('id', input.data).eq('user_id', user.id).maybeSingle();
  if (!post) return NextResponse.json({ error: 'Post not found' }, { status: 404 });

  if (post.status === 'publishing' || post.status === 'failed') {
    const requeued = await db.rpc('requeue_stale_campaign_job', {
      owner_id: user.id,
      campaign_id: input.data,
    });
    // Fallback for unmigrated databases where requeue_stale_campaign_job does not yet exist
    if (requeued.error && ['42883', 'PGRST202'].includes(requeued.error.code || '')) {
      const staleCutoff = new Date(Date.now() - 60_000).toISOString();
      await db.from('publishing_jobs')
        .update({ status: 'queued', locked_at: null, run_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .eq('post_id', input.data)
        .eq('user_id', user.id)
        .in('status', ['queued', 'running', 'failed']);
      await db.from('post_targets')
        .update({ status: 'approved', updated_at: new Date().toISOString() })
        .eq('post_id', input.data)
        .in('status', ['publishing', 'failed'])
        .lt('updated_at', staleCutoff);
      await db.from('posts')
        .update({ status: 'approved', updated_at: new Date().toISOString() })
        .eq('id', input.data)
        .eq('user_id', user.id)
        .in('status', ['publishing', 'failed']);
    }
    await dispatchCampaign(db, user.id, input.data);
  } else if (post.status === 'approved') {
    await dispatchCampaign(db, user.id, input.data);
  } else {
    const res = await manageCampaign(user.id, input.data, 'queue', new Date().toISOString());
    if (!res.ok) return res;
    await dispatchCampaign(db, user.id, input.data);
  }

  const { data: refreshed } = await db
    .from('posts')
    .select('*, post_variants(*), post_targets(*)')
    .eq('id', input.data)
    .eq('user_id', user.id)
    .maybeSingle();

  return NextResponse.json({ success: true, post: refreshed || post });
}
