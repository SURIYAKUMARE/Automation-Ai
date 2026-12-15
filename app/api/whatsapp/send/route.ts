import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { signMedia } from "@/lib/publishing/media";
import { OpenWaError, sendOpenWaMessage } from "@/lib/whatsapp/openwa";

const inputSchema = z.object({
  phoneNumber: z.string().trim().max(35).transform((value) => value.replace(/[\s()+-]/g, ""))
    .refine((value) => /^(?:[1-9]\d{7,14}(?:@c\.us)?|\d{8,25}@g\.us)$/.test(value)),
  message: z.string().trim().max(4096).default(""),
  sessionId: z.uuid().optional(),
  mediaAssetIds: z.array(z.uuid()).max(10).optional(),
  mediaAssetId: z.uuid().nullish(),
}).refine((value) => Boolean(value.message || value.mediaAssetIds?.length || value.mediaAssetId));

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const body = await req.json().catch(() => null);
  if (body?.mediaUrl || body?.mediaUrls) {
    return NextResponse.json({ error: "Upload attachments to the workspace before sending." }, { status: 400 });
  }
  const input = inputSchema.safeParse(body);
  if (!input.success) return NextResponse.json({ error: "Enter a valid recipient and a message or uploaded attachment." }, { status: 400 });
  const { phoneNumber, message, sessionId, mediaAssetId, mediaAssetIds } = input.data;
  const ids = mediaAssetIds?.length ? mediaAssetIds : mediaAssetId ? [mediaAssetId] : [];
  try {
    const db = ids.length ? createAdminClient() : null;
    const mediaItems = db ? await Promise.all(ids.map(async (id) => {
      const { data, error } = await db.from("media_assets").select("file_path,file_name,mime_type")
        .eq("user_id", user.id).eq("id", id).maybeSingle();
      if (error || !data || !/^(image|video)\//.test(data.mime_type ?? "")) throw new OpenWaError("An attachment is unavailable.", 404);
      const url = await signMedia(data.file_path, user.id, 3600);
      const mediaType = data.mime_type.startsWith("video/") ? "video" as const : "image" as const;
      return { url, mediaType, mimeType: data.mime_type, filename: data.file_name || undefined };
    })) : [];
    const result = await sendOpenWaMessage({ phoneNumber, message, sessionId, mediaItems, userId: user.id });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json({ error: error instanceof OpenWaError ? error.message : "Hosted WhatsApp could not complete the request." },
      { status: error instanceof OpenWaError ? error.status : 502 });
  }
}
