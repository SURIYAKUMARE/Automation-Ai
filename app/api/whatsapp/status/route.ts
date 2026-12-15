import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { getOpenWaStatus } from "@/lib/whatsapp/openwa";

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  return NextResponse.json(await getOpenWaStatus(user.id), { headers: { "Cache-Control": "no-store" } });
}
