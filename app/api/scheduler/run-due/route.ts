import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth/session';
import { createAdminClient } from '@/lib/supabase/admin';
import { dispatchCampaign } from '@/lib/publishing/engine';
import { reconcileYouTubeProcessing } from '@/lib/publishing/youtube-processing';

export const maxDuration = 60;

/**
 * Authenticated per-user due-job runner. Ensures scheduled posts and queued
 * upload-automation jobs publish on time even when no external background worker
 * is running continuously (e.g. local dev or free-tier cron schedules).
 */
export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  try {
    const db = createAdminClient();
    const nowIso = new Date().toISOString();

    const { data: dueJobs, error: jobsError } = await db
      .from('publishing_jobs')
      .select('id, post_id')
      .eq('user_id', user.id)
      .eq('status', 'queued')
      .is('locked_at', null)
      .lte('run_at', nowIso)
      .order('run_at', { ascending: true })
      .limit(3);

    if (jobsError) throw jobsError;

    const executed: { postId: string; claimed: boolean }[] = [];
    for (const job of dueJobs || []) {
      const res = await dispatchCampaign(db, user.id, job.post_id);
      executed.push({ postId: job.post_id, claimed: Boolean(res?.claimed) });
    }

    const reconciled = await reconcileYouTubeProcessing(db, user.id).catch(() => []);

    return NextResponse.json({
      success: true,
      executedCount: executed.filter((item) => item.claimed).length,
      reconciledCount: reconciled.filter(Boolean).length,
    });
  } catch {
    return NextResponse.json({ error: 'Could not process due jobs' }, { status: 503 });
  }
}
