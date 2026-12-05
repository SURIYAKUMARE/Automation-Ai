import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { getSessionUser } from '@/lib/auth/session';
import { captionSchema, manageCampaign, postIdSchema } from '@/lib/publishing/campaign';
import { resolvePostMediaAssetIds } from '@/lib/publishing/campaign-media';
import { signMedia } from '@/lib/publishing/media';

type Context = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, { params }: Context) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  const id = postIdSchema.safeParse((await params).id);
  if (!id.success) return NextResponse.json({ error: 'Invalid post ID' }, { status: 400 });
  const db = createAdminClient();
  const { data, error } = await db.from('posts')
    .select('*,post_variants(*),post_targets(*),media:media_assets(id,file_path,media_type,mime_type,user_id,width,height,duration_seconds,file_name)')
    .eq('id', id.data).eq('user_id', user.id).maybeSingle();
  if (error) return NextResponse.json({ error: 'Could not load the post' }, { status: 503 });
  if (!data) return NextResponse.json({ error: 'Post unavailable' }, { status: 404 });

  const assetIds = await resolvePostMediaAssetIds(db, data);
  type AssetSummary = {
    id: string;
    file_path: string;
    media_type: string;
    mime_type: string;
    user_id: string;
    width?: number | null;
    height?: number | null;
    duration_seconds?: number | null;
    file_name?: string | null;
  };
  let orderedAssets: AssetSummary[] = [];
  const joinedMedia = data.media as unknown as AssetSummary | null;
  if (assetIds.length === 1 && joinedMedia?.id === assetIds[0] && joinedMedia.user_id === user.id) {
    orderedAssets = [joinedMedia];
  } else if (assetIds.length > 0) {
    const { data: assetRows } = await db.from('media_assets')
      .select('id,file_path,media_type,mime_type,user_id,width,height,duration_seconds,file_name')
      .in('id', assetIds)
      .eq('user_id', user.id);
    const byId = new Map(((assetRows || []) as AssetSummary[]).map((row) => [row.id, row]));
    orderedAssets = assetIds.map((assetId) => byId.get(assetId)).filter((row): row is AssetSummary => Boolean(row));
  }

  const mediaAssets = (await Promise.all(orderedAssets.map(async (asset) => {
    const url = await signMedia(asset.file_path, user.id).catch(() => null);
    if (!url) return null;
    return {
      id: asset.id,
      url,
      mediaType: asset.media_type,
      mimeType: asset.mime_type,
      width: asset.width ?? null,
      height: asset.height ?? null,
      durationSeconds: asset.duration_seconds ?? null,
      fileName: asset.file_name ?? null,
    };
  }))).filter((item): item is NonNullable<typeof item> => Boolean(item));

  const previewUrl = mediaAssets[0]?.url || null;
  const mediaType = mediaAssets[0]?.mediaType || null;
  return NextResponse.json({
    success: true,
    post: { ...data, media: undefined, media_asset_ids: assetIds },
    previewUrl,
    mediaType,
    mediaAssets,
  });
}

const Edit = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  variants: z.array(z.object({ id: postIdSchema, caption: captionSchema })).max(4).default([]),
});

export async function PUT(req: NextRequest, { params }: Context) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  const id = postIdSchema.safeParse((await params).id);
  const edit = Edit.safeParse(await req.json().catch(() => null));
  if (!id.success || !edit.success) return NextResponse.json({ error: 'Invalid post edits' }, { status: 400 });
  const { error, data } = await createAdminClient().rpc('edit_campaign', {
    owner_id: user.id, campaign_id: id.data, campaign_title: edit.data.title ?? null, variants: edit.data.variants,
  });
  if (error) return NextResponse.json({ error: 'Could not save post edits' }, { status: 503 });
  if (!data) return NextResponse.json({ error: 'Post cannot be edited in its current state' }, { status: 409 });
  return NextResponse.json({ success: true });
}

export async function DELETE(req: NextRequest, { params }: Context) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  const id = postIdSchema.safeParse((await params).id);
  if (!id.success) return NextResponse.json({ error: 'Invalid post ID' }, { status: 400 });
  return manageCampaign(user.id, id.data, 'cancel');
}
