import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { postIdSchema } from "@/lib/publishing/campaign";
import { signMedia } from "@/lib/publishing/media";
import { OpenWaMediaAttachment, sendOpenWaMessage } from "@/lib/whatsapp/openwa";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

  try {
    const body = await req.json().catch(() => null);
    const phoneNumber = typeof body?.phoneNumber === "string" ? body.phoneNumber.trim() : "";
    const message = typeof body?.message === "string" ? body.message : "";
    const sessionId = typeof body?.sessionId === "string" ? body.sessionId : undefined;

    const rawAssetIds: string[] = Array.isArray(body?.mediaAssetIds)
      ? body.mediaAssetIds.filter((id: unknown): id is string => typeof id === "string")
      : typeof body?.mediaAssetId === "string" && body.mediaAssetId
        ? [body.mediaAssetId]
        : [];
    const assetIds = rawAssetIds.filter((id) => postIdSchema.safeParse(id).success).slice(0, 10);

    const directUrls: string[] = Array.isArray(body?.mediaUrls)
      ? body.mediaUrls
      : typeof body?.mediaUrl === "string" && body.mediaUrl
        ? [body.mediaUrl]
        : [];

    if (!phoneNumber || (!message.trim() && assetIds.length === 0 && directUrls.length === 0)) {
      return NextResponse.json(
        { error: "Phone number and either a message body or uploaded media are required." },
        { status: 400 }
      );
    }

    let mediaItems: OpenWaMediaAttachment[] = [];

    if (assetIds.length > 0) {
      const db = createAdminClient();
      const { data: assets, error } = await db
        .from("media_assets")
        .select("id, user_id, file_path, file_name, media_type, mime_type")
        .in("id", assetIds)
        .eq("user_id", user.id);
      if (error) throw error;

      const byId = new Map((assets || []).map((a) => [a.id, a]));
      const resolved = await Promise.all(
        assetIds.map(async (id) => {
          const asset = byId.get(id);
          if (!asset) return null;
          const url = await signMedia(asset.file_path, user.id, 3600).catch(() => null);
          if (!url) return null;
          const mediaType: "image" | "video" =
            asset.media_type === "video" || asset.mime_type?.startsWith("video/") ? "video" : "image";
          return {
            url,
            mediaType,
            mimeType: asset.mime_type || (mediaType === "video" ? "video/mp4" : "image/jpeg"),
            filename: asset.file_name || undefined,
          } satisfies OpenWaMediaAttachment;
        })
      );
      mediaItems = resolved.filter((item): item is NonNullable<typeof item> => Boolean(item));
    } else if (directUrls.length > 0) {
      if (directUrls.some((u) => typeof u === "string" && u.startsWith("blob:"))) {
        return NextResponse.json(
          { error: "Browser preview blob URLs cannot be delivered via WhatsApp. Wait for the cloud media upload to complete." },
          { status: 400 }
        );
      }
      mediaItems = directUrls
        .filter((u): u is string => typeof u === "string" && /^https?:\/\//i.test(u))
        .slice(0, 10)
        .map((url) => ({
          url,
          mediaType: /\.(mp4|mov|webm)(\?|$)/i.test(url) ? "video" : "image",
        }));
    }

    const result = await sendOpenWaMessage({
      phoneNumber,
      message,
      sessionId,
      mediaItems,
      userId: user.id,
    });

    return NextResponse.json(result);
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Could not send WhatsApp message";
    return NextResponse.json(
      {
        success: false,
        error: errorMsg,
      },
      { status: 500 }
    );
  }
}
