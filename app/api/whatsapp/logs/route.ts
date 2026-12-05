import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { getTransmissionLogs } from "@/lib/whatsapp/openwa";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const logs = getTransmissionLogs(user.id);
  return NextResponse.json({ logs });
}
