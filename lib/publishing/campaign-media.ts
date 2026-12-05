import type { createAdminClient } from '@/lib/supabase/admin';

type Database = ReturnType<typeof createAdminClient>;

let multiMediaColumnSupported: boolean | null = null;

/**
 * Detects whether the connected database already has the posts.media_asset_ids column
 * from migration 20261203000000_multi_image_posts.sql.
 */
export async function supportsMultiMediaColumn(db: Database): Promise<boolean> {
  if (multiMediaColumnSupported !== null) return multiMediaColumnSupported;
  try {
    const { error } = await db.from('posts').select('media_asset_ids').limit(0);
    if (!error) {
      multiMediaColumnSupported = true;
      return true;
    }
    if (['42703', 'PGRST204'].includes(error.code || '')) {
      multiMediaColumnSupported = false;
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

/**
 * Fallback manifest storage when running against a database before the multi-image migration is applied.
 */
export async function saveMultiMediaFallback(
  db: Database,
  userId: string,
  postId: string,
  assetIds: string[]
): Promise<void> {
  if (assetIds.length <= 1) return;
  try {
    await db.from('audit_logs').insert({
      user_id: userId,
      action: 'campaign_media_manifest',
      entity_type: 'post',
      entity_id: postId,
      details: { media_asset_ids: assetIds },
    });
  } catch {
    // Non-fatal fallback
  }
}

/**
 * Resolves the ordered list of media asset IDs for a post, supporting both native
 * posts.media_asset_ids and unmigrated databases via the fallback manifest.
 */
export async function resolvePostMediaAssetIds(
  db: Database,
  post: { id: string; user_id: string; media_asset_id?: string | null; media_asset_ids?: string[] | null }
): Promise<string[]> {
  if (Array.isArray(post.media_asset_ids) && post.media_asset_ids.length > 0) {
    return post.media_asset_ids;
  }

  // Only inspect fallback audit_logs if the schema does not yet expose media_asset_ids
  if (!Array.isArray(post.media_asset_ids) && post.media_asset_id) {
    const hasCol = await supportsMultiMediaColumn(db);
    if (!hasCol) {
      const { data } = await db
        .from('audit_logs')
        .select('details')
        .eq('user_id', post.user_id)
        .eq('action', 'campaign_media_manifest')
        .eq('entity_type', 'post')
        .eq('entity_id', post.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      const ids = (data?.details as { media_asset_ids?: unknown } | null)?.media_asset_ids;
      if (Array.isArray(ids) && ids.length > 0) {
        return ids.filter((value): value is string => typeof value === 'string');
      }
    }
  }

  return post.media_asset_id ? [post.media_asset_id] : [];
}
