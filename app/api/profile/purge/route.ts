import { NextRequest, NextResponse } from 'next/server';
import { clearSessionCookie, getSessionUser, isTrustedRequestOrigin } from '@/lib/auth/session';
import { createAdminClient } from '@/lib/supabase/admin';
import { isOwnedStoragePath } from '@/lib/publishing/media';
import { supportsMultiMediaColumn } from '@/lib/publishing/campaign-media';

/**
 * Revokes all connected platform tokens for the signed-in user, removes unlinked
 * uploaded media files from storage, and clears the active session cookie.
 */
export async function POST(req: NextRequest) {
  if (!isTrustedRequestOrigin(req)) {
    return NextResponse.json({ error: 'Request origin is not allowed' }, { status: 403 });
  }
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  try {
    const db = createAdminClient();
    const now = new Date().toISOString();

    await db.from('social_accounts')
      .update({
        status: 'revoked',
        encrypted_access_token: '',
        encrypted_refresh_token: null,
        updated_at: now,
      })
      .eq('user_id', user.id)
      .neq('status', 'revoked');

    const { data: assets } = await db.from('media_assets')
      .select('id, file_path, thumbnail_path')
      .eq('user_id', user.id);

    if (assets && assets.length > 0) {
      const hasMulti = await supportsMultiMediaColumn(db);
      const { data: posts } = await db.from('posts')
        .select(hasMulti ? 'media_asset_id, media_asset_ids' : 'media_asset_id')
        .eq('user_id', user.id);

      const usedIds = new Set<string>();
      for (const p of (posts || []) as { media_asset_id?: string | null; media_asset_ids?: string[] | null }[]) {
        if (p.media_asset_id) usedIds.add(p.media_asset_id);
        if (Array.isArray(p.media_asset_ids)) p.media_asset_ids.forEach((id) => usedIds.add(id));
      }

      const removable = assets.filter((a) => !usedIds.has(a.id));
      const storagePaths = removable.flatMap((a) => {
        const list: string[] = [];
        if (isOwnedStoragePath(a.file_path, user.id)) list.push(a.file_path);
        if (a.thumbnail_path && isOwnedStoragePath(a.thumbnail_path, user.id)) list.push(a.thumbnail_path);
        return list;
      });
      if (storagePaths.length > 0) {
        await db.storage.from('media-assets').remove(storagePaths).catch(() => null);
      }
      if (removable.length > 0) {
        await db.from('media_assets')
          .delete()
          .in('id', removable.map((a) => a.id))
          .eq('user_id', user.id);
      }
    }

    return clearSessionCookie(
      NextResponse.json({
        success: true,
        message: 'Platform tokens revoked, unlinked uploads cleared, and session terminated.',
      })
    );
  } catch {
    return NextResponse.json({ error: 'Could not complete security purge.' }, { status: 503 });
  }
}
