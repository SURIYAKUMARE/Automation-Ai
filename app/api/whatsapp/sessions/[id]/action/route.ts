import { NextRequest, NextResponse } from "next/server";
import { getSessionUser } from "@/lib/auth/session";
import { z } from "zod";
import { controlOpenWaSession, OpenWaError } from "@/lib/whatsapp/openwa";

const actionSchema = z.enum(["start", "stop", "logout", "delete"]);

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: "Sign in required" }, { status: 401 });
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const action = actionSchema.safeParse(body?.action);
  if (!action.success) return NextResponse.json({ error: "Choose a valid device action." }, { status: 400 });
  try {
    await controlOpenWaSession(user.id, id, action.data);
    return NextResponse.json({ success: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof OpenWaError ? error.message : "Hosted WhatsApp could not complete the request." },
      { status: error instanceof OpenWaError ? error.status : 502 });
  }
}
