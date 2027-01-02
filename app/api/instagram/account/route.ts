import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { getSessionUser } from '@/lib/auth/session';

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser(req);
    if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

    const supabase = createAdminClient();
    const { data: account } = await supabase
      .from('social_accounts')
      .select('id,external_account_id,account_name,account_handle,avatar_url,granted_scopes,last_validated_at,status')
      .eq('user_id', user.id)
      .eq('platform', 'instagram')
      .eq('status', 'active')
      .order('created_at', { ascending: false })
      .order('id')
      .limit(1)
      .maybeSingle();

    if (!account) {
      return NextResponse.json({
        connected: false,
        account: null,
        message: 'No Instagram account currently connected',
        connectUrl: '/api/oauth/instagram',
      });
    }

    return NextResponse.json({
      connected: true,
      account: {
        id: account.id,
        externalAccountId: account.external_account_id,
        accountName: account.account_name,
        accountHandle: account.account_handle,
        avatarUrl: account.avatar_url,
        grantedScopes: account.granted_scopes,
        lastValidatedAt: account.last_validated_at,
        status: account.status,
      },
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
