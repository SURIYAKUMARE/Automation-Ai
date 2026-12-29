import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { z } from "zod";
import { OpenWaError, sendOpenWaMessage } from "@/lib/whatsapp/openwa";
import { resolveOwnedOpenWaMedia } from "@/lib/whatsapp/media";
import { normalizeWhatsAppRecipient } from "@/lib/whatsapp/recipients";

const inputSchema = z
  .object({
    phoneNumber: z.string().trim().max(40),
    defaultCountryCode: z.string().trim().max(6).optional(),
    message: z.string().trim().max(4096).default(""),
    sessionId: z.uuid().optional(),
    mediaAssetIds: z.array(z.uuid()).max(10).optional(),
    mediaAssetId: z.uuid().nullish(),
  })
  .refine((value) => Boolean(value.message || value.mediaAssetIds?.length || value.mediaAssetId));

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

  const body = await req.json().catch(() => null);
  if (body?.mediaUrl || body?.mediaUrls) {
    return NextResponse.json({ error: "Upload attachments to the workspace before sending." }, { status: 400 });
  }

  const input = inputSchema.safeParse(body);
  if (!input.success) {
    return NextResponse.json(
      { error: "Enter a valid recipient and a message or uploaded photo/video." },
      { status: 400 }
    );
  }

  const normalizedPhone = normalizeWhatsAppRecipient(input.data.phoneNumber, input.data.defaultCountryCode);
  if (!normalizedPhone) {
    return NextResponse.json(
      { error: "Enter a valid phone number with country code or WhatsApp group ID." },
      { status: 400 }
    );
  }

  const { message, sessionId, mediaAssetId, mediaAssetIds } = input.data;
  const ids = mediaAssetIds?.length ? mediaAssetIds : mediaAssetId ? [mediaAssetId] : [];

  try {
    const mediaItems = await resolveOwnedOpenWaMedia(user.id, ids, 3600);
    const result = await sendOpenWaMessage({
      phoneNumber: normalizedPhone,
      message,
      sessionId,
      mediaItems,
      userId: user.id,
    });
    return NextResponse.json(result);
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof OpenWaError ? error.message : "Hosted WhatsApp could not complete the request." },
      { status: error instanceof OpenWaError ? error.status : 502 }
    );
  }
}
