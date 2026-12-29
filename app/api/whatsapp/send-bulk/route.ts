import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { z } from "zod";
import { OpenWaError, sendOpenWaBulkMessages } from "@/lib/whatsapp/openwa";
import { resolveOwnedOpenWaMedia } from "@/lib/whatsapp/media";
import { formatWhatsAppMessage, normalizeWhatsAppRecipient } from "@/lib/whatsapp/recipients";

const recipientEntrySchema = z.union([
  z.string().trim().min(1).max(60),
  z.object({
    phoneNumber: z.string().trim().min(1).max(60),
    name: z.string().trim().max(120).optional(),
  }),
]);

const bulkInputSchema = z
  .object({
    recipients: z.array(recipientEntrySchema).min(1).max(200),
    defaultCountryCode: z.string().trim().max(6).optional(),
    message: z.string().trim().max(4096).default(""),
    sessionId: z.uuid().optional(),
    mediaAssetIds: z.array(z.uuid()).max(10).optional(),
    mediaAssetId: z.uuid().nullish(),
    delayMs: z.number().int().min(250).max(10_000).optional(),
  })
  .refine((value) => Boolean(value.message || value.mediaAssetIds?.length || value.mediaAssetId));

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });

  const body = await req.json().catch(() => null);
  if (body?.mediaUrl || body?.mediaUrls) {
    return NextResponse.json({ error: "Upload attachments to the workspace before sending." }, { status: 400 });
  }

  const parsed = bulkInputSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Provide 1 to 200 recipients and a message or uploaded photo/video." },
      { status: 400 }
    );
  }

  const { recipients, defaultCountryCode, message, sessionId, mediaAssetId, mediaAssetIds, delayMs } = parsed.data;
  const ids = mediaAssetIds?.length ? mediaAssetIds : mediaAssetId ? [mediaAssetId] : [];

  const seen = new Set<string>();
  const validTargets: Array<{ phoneNumber: string; name?: string; message: string }> = [];
  const duplicates: string[] = [];
  const invalid: string[] = [];

  for (const item of recipients) {
    const rawPhone = typeof item === "string" ? item : item.phoneNumber;
    const name = typeof item === "string" ? undefined : item.name;
    const normalized = normalizeWhatsAppRecipient(rawPhone, defaultCountryCode);

    if (!normalized) {
      invalid.push(rawPhone);
      continue;
    }

    const dedupeKey = normalized.endsWith("@c.us") ? normalized.slice(0, -5) : normalized;
    if (seen.has(dedupeKey)) {
      duplicates.push(rawPhone);
      continue;
    }
    seen.add(dedupeKey);

    validTargets.push({
      phoneNumber: normalized,
      name,
      message: formatWhatsAppMessage(message, { name, normalized }),
    });
  }

  if (!validTargets.length) {
    return NextResponse.json(
      { error: "No valid WhatsApp numbers found. Include country codes (e.g. +91 98765 43210).", invalid },
      { status: 400 }
    );
  }

  try {
    // Sign attachments for 2 hours so OpenWA can fetch them reliably across larger batches
    const mediaItems = await resolveOwnedOpenWaMedia(user.id, ids, 7200);
    const result = await sendOpenWaBulkMessages({
      recipients: validTargets,
      sessionId,
      mediaItems,
      userId: user.id,
      delayMs,
    });

    return NextResponse.json({
      ...result,
      invalid,
      duplicates,
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof OpenWaError ? error.message : "Hosted WhatsApp could not complete the bulk send." },
      { status: error instanceof OpenWaError ? error.status : 502 }
    );
  }
}
