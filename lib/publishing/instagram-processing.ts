import type { createAdminClient } from '@/lib/supabase/admin';
import { getAccountAccessToken } from '@/lib/publishing/engine';
import { fetchInstagramReceipt, instagramGraphBase, instagramSubmissionPrefix, overlappingInstagramSubmissions } from '@/lib/publishing/instagram-receipt';

type Database = ReturnType<typeof createAdminClient>;

export async function reconcileInstagramProcessing(db: Database, ownerId?: string) {
  const now = new Date().toISOString();
  const stalled = new Date(Date.now() - 95_000).toISOString();
  let query = db.from('post_targets')
    .select('id,post_id,status,updated_at,external_post_id,post:posts!inner(user_id),account:social_accounts(*)')
    .eq('platform', 'instagram').is('external_post_url', null).not('external_post_id', 'is', null)
    .or(`status.eq.processing,and(status.eq.publishing,updated_at.lt.${stalled})`)
    .lte('updated_at', new Date(Date.now() - 12_000).toISOString()).order('updated_at').limit(3);
  if (ownerId) query = query.eq('post.user_id', ownerId);
  const { data: rows, error } = await query;
  if (error) throw error;

  return Promise.all(rows.map(async (target) => {
    const account = target.account as unknown as Parameters<typeof getAccountAccessToken>[1] | null;
    const post = target.post as unknown as { user_id: string };
    if (!account || account.platform !== 'instagram' || account.user_id !== post.user_id || account.status !== 'active') return false;

    // Claim this read-only status check so concurrent dashboard polls do not all hit Meta.
    const check = await db.from('post_targets').update({ updated_at: now })
      .eq('id', target.id).eq('status', target.status).eq('updated_at', target.updated_at)
      .eq('external_post_id', target.external_post_id).select('id').maybeSingle();
    if (check.error || !check.data) return false;

    try {
      if (target.external_post_id.startsWith(instagramSubmissionPrefix)) {
        const { data: siblings, error: siblingError } = await db.from('post_targets').select('external_post_id')
          .eq('platform', 'instagram').eq('social_account_id', account.id).neq('id', target.id)
          .like('external_post_id', `${instagramSubmissionPrefix}%`);
        if (siblingError || siblings.some((row) => overlappingInstagramSubmissions(target.external_post_id, row.external_post_id))) return false;
      }
      const token = await getAccountAccessToken(db, account);
      if (!token) return false;
      const receipt = await fetchInstagramReceipt(instagramGraphBase(account.metadata), account.external_account_id, token, target.external_post_id);
      if (!receipt) return false;

      const { data: conflicts, error: conflictError } = await db.from('post_targets').select('id')
        .eq('platform', 'instagram').eq('social_account_id', account.id).eq('external_post_id', receipt.id).neq('id', target.id).limit(1);
      if (conflictError || conflicts.length) return false;
      const { data: saved, error: saveError } = await db.from('post_targets').update({
        status: 'published', external_post_id: receipt.id, external_post_url: receipt.permalink,
        published_at: receipt.publishedAt, updated_at: now, error_message: null, retryable: false,
      }).eq('id', target.id).eq('post_id', target.post_id).eq('social_account_id', account.id)
        .eq('status', target.status).eq('external_post_id', target.external_post_id).select('id').maybeSingle();
      if (saveError || !saved) return false;

      await db.from('publishing_attempts').update({
        status: 'published', external_post_id: receipt.id, external_post_url: receipt.permalink, error_code: null, error_message: null,
      }).eq('post_id', target.post_id).eq('social_account_id', account.id).eq('platform', 'instagram')
        .eq('status', 'processing').eq('external_post_id', target.external_post_id);

      const { data: campaign } = await db.from('posts').select('status,post_targets(status)')
        .eq('id', target.post_id).eq('user_id', post.user_id).single();
      if (campaign?.post_targets.every((entry) => entry.status === 'published')) {
        await db.from('posts').update({ status: 'published', scheduled_for: null, published_at: receipt.publishedAt, updated_at: now })
          .eq('id', target.post_id).eq('user_id', post.user_id).eq('status', campaign.status);
        await db.from('publishing_jobs').update({ status: 'completed', last_error: null, updated_at: now })
          .eq('post_id', target.post_id).eq('user_id', post.user_id).in('status', ['queued', 'failed']);
        await db.from('publishing_jobs').update({ status: 'completed', last_error: null, updated_at: now })
          .eq('post_id', target.post_id).eq('user_id', post.user_id).eq('status', 'running').lt('updated_at', stalled);
      }
      return true;
    } catch {
      return false;
    }
  }));
}
