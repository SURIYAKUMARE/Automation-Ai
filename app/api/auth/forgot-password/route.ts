import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient, SupabaseConfigurationError } from '@/lib/supabase/admin';
import { getCanonicalAppOrigin } from '@/lib/auth/canonical-origin';
import { isTrustedRequestOrigin } from '@/lib/auth/session';

const ForgotSchema = z.object({
  email: z.string().trim().email().max(254),
});

export async function POST(req: NextRequest) {
  if (!isTrustedRequestOrigin(req)) {
    return NextResponse.json({ error: 'Request origin is not allowed' }, { status: 403 });
  }
  const input = ForgotSchema.safeParse(await req.json().catch(() => null));
  if (!input.success) {
    return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 });
  }

  try {
    const db = createAdminClient();
    const { error } = await db.auth.resetPasswordForEmail(input.data.email.toLowerCase(), {
      redirectTo: `${getCanonicalAppOrigin(req)}/login`,
    });
    if (error && error.status === 429) {
      return NextResponse.json({ error: 'Too many recovery attempts. Please wait a minute and try again.' }, { status: 429 });
    }
    if (error && (!error.status || error.status >= 500)) {
      return NextResponse.json({ error: 'Password recovery is temporarily unavailable.' }, { status: 503 });
    }
    return NextResponse.json({
      success: true,
      message: 'If an account matches this email, a password reset link has been sent.',
    });
  } catch (error) {
    if (error instanceof SupabaseConfigurationError) {
      return NextResponse.json({ error: 'Password recovery is not configured on this server.' }, { status: 503 });
    }
    return NextResponse.json({ error: 'Could not start password recovery.' }, { status: 503 });
  }
}
