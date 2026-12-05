import crypto from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { logTransmission } from "@/lib/whatsapp/cloud";

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  const expectedToken =
    process.env.META_WHATSAPP_VERIFY_TOKEN || process.env.META_WEBHOOK_VERIFY_TOKEN;
  if (!expectedToken) {
    return NextResponse.json({ error: "Webhook verify token not configured" }, { status: 500 });
  }

  if (mode === "subscribe" && token && challenge !== null && timingSafeEqualStr(token, expectedToken)) {
    return new NextResponse(challenge, {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }

  return NextResponse.json({ error: "Verification token mismatch" }, { status: 403 });
}

export async function POST(req: NextRequest) {
  try {
    const rawBody = await req.text();
    const signatureHeader = req.headers.get("x-hub-signature-256");
    const appSecret = process.env.META_APP_SECRET;
    if (!appSecret) {
      return NextResponse.json({ error: "Webhook app secret not configured" }, { status: 500 });
    }
    if (!signatureHeader) {
      return NextResponse.json({ error: "Missing X-Hub-Signature-256 header" }, { status: 401 });
    }
    const expectedSignature = `sha256=${crypto.createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex")}`;
    if (!timingSafeEqualStr(signatureHeader, expectedSignature)) {
      return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
    }

    const payload = JSON.parse(rawBody);
    const entry = payload?.entry?.[0];
    const changes = entry?.changes?.[0];
    const value = changes?.value;

    if (value?.statuses?.[0]) {
      const statusObj = value.statuses[0];
      logTransmission({
        id: statusObj.id || `wamid.STATUS_${Date.now()}`,
        recipient: `+${statusObj.recipient_id}`,
        messagePreview: `Status Update: ${statusObj.status}`,
        status: statusObj.status === "read" ? "read" : statusObj.status === "delivered" ? "delivered" : "sent",
        provider: "meta_cloud_api",
        timestamp: new Date().toISOString(),
      });
    }

    return NextResponse.json({ received: true });
  } catch {
    return NextResponse.json({ received: false }, { status: 400 });
  }
}
