import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { requestOpenWaPairingCode, OpenWaError } from "@/lib/whatsapp/openwa";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const phone = typeof body?.phoneNumber === "string" ? body.phoneNumber.replace(/[\s()+-]/g, "") : "";
  if (!/^[1-9]\d{7,14}$/.test(phone)) return NextResponse.json({ error: "Enter a phone number with its country code." }, { status: 400 });
  try {
    const result = await requestOpenWaPairingCode(user.id, id, phone);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof OpenWaError ? error.message : "Hosted WhatsApp could not complete the request." },
      { status: error instanceof OpenWaError ? error.status : 502 });
  }
}
