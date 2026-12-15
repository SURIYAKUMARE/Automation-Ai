import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { createOpenWaSession, OpenWaError } from "@/lib/whatsapp/openwa";

export { GET } from "../status/route";

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const body = await req.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name : "";
  if (!name.trim() || name.length > 60) return NextResponse.json({ error: "Enter a device name of up to 60 characters." }, { status: 400 });
  try {
    const session = await createOpenWaSession(user.id, name);
    return NextResponse.json({ success: true, session }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: error instanceof OpenWaError ? error.message : "Hosted WhatsApp could not complete the request." },
      { status: error instanceof OpenWaError ? error.status : 502 });
  }
}
