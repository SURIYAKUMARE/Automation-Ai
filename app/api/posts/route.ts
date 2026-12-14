import { after, NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getSessionUser } from '@/lib/auth/session';
import { postIdSchema } from '@/lib/publishing/campaign';
import { reconcileYouTubeProcessing } from '@/lib/publishing/youtube-processing';
import { reconcileInstagramProcessing } from '@/lib/publishing/instagram-processing';
import { supportsMultiMediaColumn } from '@/lib/publishing/campaign-media';

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser(req);
    if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
    const userId = user.id;

    const { searchParams } = new URL(req.url);
    const view = searchParams.get('view');
    const status = searchParams.get('status') ?? (view && ['draft', 'scheduled', 'published'].includes(view) ? view : null);
    const limit = Math.min(100, Math.max(1, Number.parseInt(searchParams.get('limit') || '50', 10) || 50));

    const supabase = createAdminClient();

    let query = supabase
      .from('posts')
      .select('*, post_variants(*), post_targets(*)')
      .eq('user_id', userId)
      .order(view === 'scheduled' || view === 'queue' ? 'scheduled_for' : 'created_at', {
        ascending: view === 'scheduled' || view === 'queue', nullsFirst: view === 'queue',
      })
      .limit(limit);

    if (status && status !== 'all') {
      query = query.eq('status', status);
    }
    if (view === 'queue') {
      query = query.in('status', ['approved', 'scheduled', 'publishing', 'processing']);
    }
    const post = searchParams.get('post');
    if (post) {
      const id = postIdSchema.safeParse(post);
      if (!id.success) return NextResponse.json({ error: 'Invalid post ID' }, { status: 400 });
      query = query.eq('id', id.data);
    }
    if (status === 'scheduled') {
      const from = Date.parse(searchParams.get('from') ?? '');
      const until = Date.parse(searchParams.get('until') ?? '');
      if (Number.isFinite(from)) query = query.gte('scheduled_for', new Date(from).toISOString());
      if (Number.isFinite(until)) query = query.lt('scheduled_for', new Date(until).toISOString());
    }

    const { data: posts, error } = await query;

    if (error) return NextResponse.json({ error: 'Could not load posts' }, { status: 503 });

    const needsCheck = (platform: string, age: number) => posts?.some((entry) => entry.post_targets?.some((target: {
      platform: string; status: string; external_post_id?: string; updated_at: string;
    }) => target.platform === platform && target.external_post_id &&
      ((target.status === 'processing' && Date.parse(target.updated_at) <= Date.now() - age) ||
       (platform === 'instagram' && target.status === 'publishing' && Date.parse(target.updated_at) <= Date.now() - 95_000))));
    const checkYouTube = needsCheck('youtube', 60_000);
    const checkInstagram = needsCheck('instagram', 12_000);
    if (checkYouTube || checkInstagram) {
      after(async () => {
        await Promise.allSettled([
          checkYouTube && reconcileYouTubeProcessing(supabase, userId),
          checkInstagram && reconcileInstagramProcessing(supabase, userId),
        ]);
      });
    }

    let enrichedPosts = posts || [];
    if (enrichedPosts.length > 0) {
      const hasCol = await supportsMultiMediaColumn(supabase);
      if (!hasCol) {
        const ids = enrichedPosts.map((p: { id: string }) => p.id);
        const { data: manifests } = await supabase
          .from('audit_logs')
          .select('entity_id, details')
          .eq('user_id', userId)
          .eq('action', 'campaign_media_manifest')
          .eq('entity_type', 'post')
          .in('entity_id', ids);
        const map = new Map<string, string[]>();
        for (const row of manifests || []) {
          const arr = (row.details as { media_asset_ids?: unknown } | null)?.media_asset_ids;
          if (row.entity_id && Array.isArray(arr) && !map.has(row.entity_id)) {
            map.set(row.entity_id, arr.filter((v): v is string => typeof v === 'string'));
          }
        }
        enrichedPosts = enrichedPosts.map((p: { id: string; media_asset_id?: string | null }) => ({
          ...p,
          media_asset_ids: map.get(p.id) || (p.media_asset_id ? [p.media_asset_id] : []),
        }));
      }
    }

    return NextResponse.json({
      success: true,
      posts: enrichedPosts,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message, posts: [] }, { status: 500 });
  }
}
