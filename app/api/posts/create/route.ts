import { NextRequest, NextResponse, after } from 'next/server';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getSessionUser } from '@/lib/auth/session';
import { createAdminClient } from '@/lib/supabase/admin';
import { captionSchema, platformSchema, postIdSchema } from '@/lib/publishing/campaign';
import { saveMultiMediaFallback, supportsMultiMediaColumn } from '@/lib/publishing/campaign-media';
import { captionLimits, mediaCompatibilityError } from '@/lib/publishing/compatibility';
import { dispatchCampaign } from '@/lib/publishing/engine';
import { parseHashtagList, RATHINAM_DEFAULT_AUTO_TAGS } from '@/lib/branding/rathinam';

export const maxDuration = 60;

const CreatePost = z.object({
  requestId: postIdSchema.nullable().optional(),
  mediaAssetId: postIdSchema.nullable().optional(),
  mediaAssetIds: z.array(postIdSchema).max(10).nullable().optional(),
  mediaUrl: z.string().nullable().optional(),
  title: z.string().trim().max(200).optional(),
  rawPrompt: z.string().trim().max(4000).optional(),
  draft: z.boolean().default(false),
  replaceDraft: z.boolean().default(false),
  queueNext: z.boolean().default(false),
  async: z.boolean().default(false),
  publishingMode: z.enum(['automatic', 'manual_approval']).default('manual_approval'),
  scheduledFor: z.string().datetime({ offset: true }).nullable().optional(),
  recurrences: z.array(z.string().datetime({ offset: true })).max(7).default([]),
  targetPlatforms: z.array(platformSchema).min(1).max(4),
  accountIds: z.array(postIdSchema).max(20).nullable().optional(),
  variants: z.array(z.object({
    platform: platformSchema,
    caption: z.string().max(10000).default(''),
    title: z.string().trim().max(200).optional(),
    hashtags: z.array(z.string().trim().min(1).max(100)).max(30).default([]),
    keywords: z.array(z.string().trim().min(1).max(100)).max(15).default([]),
    youtubePrivacy: z.enum(['private', 'unlisted', 'public']).optional(),
    altText: z.string().trim().max(1000).optional(),
    callToAction: z.string().max(400).optional(),
    language: z.enum(['English', 'Tamil', 'Tanglish']).default('English'),
    tone: z.string().max(40).default('Professional'),
  })).max(4),
}).refine((post) => {
  if (post.draft) return true;
  return new Set(post.targetPlatforms).size === post.targetPlatforms.length &&
    post.variants.length > 0 &&
    post.targetPlatforms.every((platform) => post.variants.some((v) => v.platform === platform));
}, { message: 'All selected platforms must have configured content' });

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });
  const rawPayload = await req.json().catch(() => null);
  if (!rawPayload) return NextResponse.json({ error: 'Invalid request body' }, { status: 400 });

  // Normalize payload: accept both variants and postVariants, handle draft flag, snake_case aliases, and nullable IDs
  const rawVariants = (rawPayload.variants || rawPayload.postVariants || []).map((v: any) => ({
    ...v,
    youtubePrivacy: v.youtubePrivacy || v.youtube_privacy,
    altText: v.altText || v.alt_text,
    callToAction: v.callToAction || v.call_to_action,
  }));
  const isDraft = rawPayload.draft === true || rawPayload.status === 'draft';
  const rawAssetIds = Array.isArray(rawPayload.mediaAssetIds)
    ? rawPayload.mediaAssetIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0)
    : undefined;
  const normalized = {
    ...rawPayload,
    draft: isDraft,
    variants: rawVariants,
    mediaAssetIds: rawAssetIds && rawAssetIds.length ? rawAssetIds : undefined,
    mediaAssetId: (rawAssetIds && rawAssetIds[0]) || rawPayload.mediaAssetId || undefined,
    accountIds: Array.isArray(rawPayload.accountIds) && rawPayload.accountIds.length ? rawPayload.accountIds : undefined,
    scheduledFor: rawPayload.scheduledFor || undefined,
  };

  const parsed = CreatePost.safeParse(normalized);
  if (!parsed.success) {
    const firstErr = parsed.error.issues[0];
    const field = firstErr.path.length ? firstErr.path.join('.') : 'Form';
    const errMsg = `${field}: ${firstErr.message}`;
    console.error('CreatePost validation failed:', parsed.error.issues);
    return NextResponse.json({ error: errMsg, details: parsed.error.issues }, { status: 400 });
  }
  const post = parsed.data;
  if (post.queueNext && (post.draft || post.recurrences.length || post.scheduledFor)) {
    return NextResponse.json({ error: 'Choose either the next queue slot or a custom schedule' }, { status: 400 });
  }
  if (!post.draft && post.scheduledFor && Date.parse(post.scheduledFor) <= Date.now()) {
    return NextResponse.json({ error: 'Choose a future date and time' }, { status: 400 });
  }
  if (!post.draft && post.accountIds?.length === 0 && !post.targetPlatforms?.length) {
    return NextResponse.json({ error: 'Choose a connected account for each platform' }, { status: 400 });
  }
  if (post.recurrences.length && (post.draft || !post.scheduledFor || post.publishingMode !== 'automatic' ||
    post.recurrences.some((date, index) => {
      const previous = index ? post.recurrences[index - 1] : post.scheduledFor!;
      return Math.abs(Date.parse(date) - Date.parse(previous) - 7 * 86_400_000) > 7_200_000;
    }))) {
    return NextResponse.json({ error: 'Weekly repeats require an approved future schedule' }, { status: 400 });
  }
  try {
    const db = createAdminClient();
    const id = post.requestId ?? randomUUID();
    if (post.requestId) {
      const existing = await db.from('posts').select('*').eq('id', id).eq('user_id', user.id).maybeSingle();
      if (existing.error) throw existing.error;
      if (existing.data && (!post.replaceDraft || existing.data.status !== 'draft')) {
        return NextResponse.json({ success: true, post: existing.data });
      }
      if (!existing.data && post.replaceDraft) return NextResponse.json({ error: 'Draft unavailable' }, { status: 404 });
    }
    const resolvedAssetIds = post.mediaAssetIds?.length
      ? post.mediaAssetIds
      : post.mediaAssetId
        ? [post.mediaAssetId]
        : [];
    const primaryAssetId = resolvedAssetIds[0] ?? post.mediaAssetId ?? undefined;

    type MediaCompatRow = {
      id: string;
      mime_type: string;
      media_type?: 'image' | 'video';
      width?: number;
      height?: number;
      duration_seconds?: number;
      video_codec?: string;
    };
    const [mediaResult, accountsResult] = await Promise.all([
      resolvedAssetIds.length > 0
        ? db.from('media_assets')
            .select('id,mime_type,media_type,width,height,duration_seconds,video_codec')
            .in('id', resolvedAssetIds)
            .eq('user_id', user.id)
        : Promise.resolve({ data: [] as MediaCompatRow[], error: null }),
      db.from('social_accounts')
        .select('id, platform')
        .eq('user_id', user.id)
        .in('platform', post.targetPlatforms)
        .eq('status', 'active'),
    ]);
    if (mediaResult.error) throw mediaResult.error;
    let orderedMedia: MediaCompatRow[] = [];
    if (resolvedAssetIds.length > 0) {
      const byId = new Map(((mediaResult.data || []) as MediaCompatRow[]).map((item) => [item.id, item]));
      orderedMedia = resolvedAssetIds
        .map((assetId) => byId.get(assetId))
        .filter((item): item is MediaCompatRow => Boolean(item));
      if (orderedMedia.length !== resolvedAssetIds.length) {
        return NextResponse.json({ error: 'Uploaded media is unavailable' }, { status: 404 });
      }
    }

    if (!post.draft) {
      const compatInput = orderedMedia.length > 1 ? orderedMedia : orderedMedia[0];
      for (const variant of post.variants) {
        if (!variant.caption.trim()) return NextResponse.json({ error: 'Add a caption for ' + variant.platform }, { status: 400 });
        const compatibility = mediaCompatibilityError(variant.platform, compatInput);
        if (compatibility) return NextResponse.json({ error: compatibility }, { status: 400 });
        if (variant.platform === 'youtube' && (!variant.title || variant.title.length > 100)) {
          return NextResponse.json({ error: 'YouTube requires a video and a title of at most 100 characters' }, { status: 400 });
        }
        const existingTags = new Set((variant.caption.match(/#[\p{L}\p{M}\p{N}_]+/gu) || []).map((t: string) => t.toLowerCase()));
        const requestedTags = parseHashtagList(variant.hashtags || []);
        const mergedTags = parseHashtagList([...requestedTags, ...RATHINAM_DEFAULT_AUTO_TAGS]).slice(0, 30);
        const fitTags: string[] = [];
        let extraLen = 0;
        for (const tag of requestedTags) {
          if (existingTags.has(tag.toLowerCase())) {
            fitTags.push(tag);
            continue;
          }
          const added = (extraLen ? 1 : 2) + tag.length;
          if (variant.caption.length + extraLen + added > captionLimits[variant.platform]) {
            return NextResponse.json({ error: variant.platform + ' caption and hashtags exceed the length limit' }, { status: 400 });
          }
          fitTags.push(tag);
          extraLen += added;
        }
        for (const tag of mergedTags) {
          if (fitTags.some((t) => t.toLowerCase() === tag.toLowerCase())) continue;
          if (existingTags.has(tag.toLowerCase())) {
            fitTags.push(tag);
            continue;
          }
          const added = (extraLen ? 1 : 2) + tag.length;
          if (variant.caption.length + extraLen + added <= captionLimits[variant.platform]) {
            fitTags.push(tag);
            extraLen += added;
          }
        }
        variant.hashtags = fitTags;
      }
    }

    if (accountsResult.error) throw accountsResult.error;
    const available = accountsResult.data || [];
    if (!post.draft && post.accountIds?.some((id) => !available.some((account) => account.id === id))) {
      return NextResponse.json({ error: 'A selected account is unavailable. Choose an active account in your workspace.' }, { status: 409 });
    }
    const accounts: { id: string; platform: string }[] = [];

    for (const platform of post.targetPlatforms) {
      const explicitForPlatform = post.accountIds?.length
        ? available.filter((a) => a.platform === platform && post.accountIds!.includes(a.id))
        : [];
      const selectedForPlatform = explicitForPlatform.length > 0
        ? explicitForPlatform
        : available.filter((a) => a.platform === platform).slice(0, 1);

      for (const chosen of selectedForPlatform) {
        if (!accounts.some((a) => a.id === chosen.id)) {
          accounts.push(chosen);
        }
      }
    }

    if (!post.draft && accounts.length === 0) {
      return NextResponse.json({ error: 'Please connect at least one active social account in Social Accounts before publishing.' }, { status: 409 });
    }
    const status = post.draft ? 'draft' : post.publishingMode === 'manual_approval' ? 'pending_approval' :
      post.scheduledFor ? 'scheduled' : 'approved';
    const { data, error } = await db.rpc(post.queueNext ? 'create_queued_campaign' : 'create_campaign', {
      owner_id: user.id,
      campaign: {
        id, title: post.title || 'Untitled post', raw_prompt: post.rawPrompt,
        media_asset_id: primaryAssetId,
        media_asset_ids: resolvedAssetIds,
        publishing_mode: post.publishingMode, status, scheduled_for: post.draft ? null : post.scheduledFor,
        target_platforms: post.targetPlatforms,
        recurrences: post.recurrences,
        replace_draft: post.replaceDraft,
      },
      variants: post.variants.map((variant) => ({ ...variant, call_to_action: variant.callToAction, youtube_privacy: variant.youtubePrivacy, alt_text: variant.altText })),
      destinations: accounts,
    });
    if (error?.message.includes('Connect an active account')) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (error || !data?.id) throw error ?? new Error('Post was not saved');

    if (resolvedAssetIds.length > 1) {
      const storedMulti = Array.isArray((data as { media_asset_ids?: unknown }).media_asset_ids) &&
        (data as { media_asset_ids: unknown[] }).media_asset_ids.length === resolvedAssetIds.length;
      if (!storedMulti) {
        if (await supportsMultiMediaColumn(db)) {
          await db.from('posts').update({ media_asset_ids: resolvedAssetIds }).eq('id', id).eq('user_id', user.id);
        } else {
          await saveMultiMediaFallback(db, user.id, id, resolvedAssetIds);
        }
      }
    }

    if (status === 'approved' && !post.scheduledFor && !post.queueNext && post.publishingMode === 'automatic') {
      if (post.async) {
        after(async () => {
          try {
            await dispatchCampaign(db, user.id, id);
          } catch (dispatchErr) {
            console.error('Async dispatchCampaign error:', dispatchErr);
          }
        });
      } else {
        await dispatchCampaign(db, user.id, id);
        const { data: updatedPost } = await db
          .from('posts')
          .select('*, post_variants(*), post_targets(*)')
          .eq('id', id)
          .eq('user_id', user.id)
          .maybeSingle();
        if (updatedPost) {
          return NextResponse.json({
            success: true,
            post: { ...updatedPost, media_asset_ids: updatedPost.media_asset_ids?.length ? updatedPost.media_asset_ids : resolvedAssetIds },
          }, { status: 201 });
        }
      }
    }

    return NextResponse.json({
      success: true,
      post: { ...data, media_asset_ids: data.media_asset_ids?.length ? data.media_asset_ids : resolvedAssetIds },
    }, { status: 201 });
  } catch {
    return NextResponse.json({ error: 'Could not save the post. Try again.' }, { status: 503 });
  }
}
