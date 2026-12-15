import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { getOpenWaSessionQR, OpenWaError } from "@/lib/whatsapp/openwa";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const { id } = await params;
  try {
    const result = await getOpenWaSessionQR(user.id, id);
    return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return NextResponse.json({ error: error instanceof OpenWaError ? error.message : "Hosted WhatsApp could not complete the request." },
      { status: error instanceof OpenWaError ? error.status : 502 });
  }
}
