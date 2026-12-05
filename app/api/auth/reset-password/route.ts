import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { createAdminClient, SupabaseConfigurationError } from '@/lib/supabase/admin';
import { isTrustedRequestOrigin } from '@/lib/auth/session';

const ResetPasswordSchema = z.object({
  accessToken: z.string().trim().min(10).max(4096),
  password: z.string().min(6).max(128),
});

export async function POST(req: NextRequest) {
  if (!isTrustedRequestOrigin(req)) {
    return NextResponse.json({ error: 'Request origin is not allowed' }, { status: 403 });
  }

  const parsed = ResetPasswordSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Provide a valid recovery token and a password with at least 6 characters.' },
      { status: 400 }
    );
  }

  try {
    const db = createAdminClient();
    const { data, error } = await db.auth.getUser(parsed.data.accessToken);
    if (error || !data?.user?.id) {
      return NextResponse.json(
        { error: 'This password reset link is invalid or expired. Request a new recovery email.' },
        { status: 401 }
      );
    }

    const { error: updateError } = await db.auth.admin.updateUserById(data.user.id, {
      password: parsed.data.password,
    });
    if (updateError) {
      return NextResponse.json(
        { error: updateError.message || 'Could not update password.' },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      email: data.user.email ?? undefined,
      message: 'Your password has been updated. Sign in with your new password.',
    });
  } catch (error) {
    if (error instanceof SupabaseConfigurationError) {
      return NextResponse.json({ error: 'Password recovery is not configured on this server.' }, { status: 503 });
    }
    return NextResponse.json({ error: 'Could not update password right now.' }, { status: 503 });
  }
}
