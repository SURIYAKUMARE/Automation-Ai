import { NextRequest, NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { decryptToken } from '@/lib/security/encryption';
import { getSessionUser } from '@/lib/auth/session';
import { canPublishToMetaPage } from '@/integrations/meta-pages';

export async function GET(req: NextRequest) {
  try {
    const user = await getSessionUser(req);
    if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

    const supabase = createAdminClient();
    const { data: accounts, error } = await supabase
      .from('social_accounts')
      .select('id,external_account_id,account_name,encrypted_access_token,status,created_at')
      .eq('user_id', user.id)
      .eq('platform', 'facebook')
      .eq('status', 'active')
      .order('created_at', { ascending: false });

    if (error) {
      return NextResponse.json({ error: 'Could not load Facebook Pages' }, { status: 503 });
    }

    if (!accounts?.length) {
      return NextResponse.json({ connected: false, pages: [] });
    }

    const version = process.env.META_GRAPH_VERSION || 'v23.0';
    const primary = accounts[0];
    try {
      const accessToken = decryptToken(primary.encrypted_access_token);
      const res = await fetch(
        `https://graph.facebook.com/${version}/me/accounts?fields=id,name,category,tasks&limit=100`,
        { headers: { Authorization: 'Bearer ' + accessToken }, signal: AbortSignal.timeout(10_000) }
      );

      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data.data) && data.data.length > 0) {
          const pages = data.data.map((p: { id: string; name: string; category?: string; tasks?: string[] }) => ({
            id: p.id,
            name: p.name,
            category: p.category ?? null,
            canManagePosts: canPublishToMetaPage(p),
          }));
          return NextResponse.json({ connected: true, pages });
        }
      }
    } catch {
      // Fall back to connected Page records stored in the workspace
    }

    return NextResponse.json({
      connected: true,
      pages: accounts.map((acc) => ({
        id: acc.external_account_id,
        name: acc.account_name,
        category: null,
        canManagePosts: true,
      })),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
