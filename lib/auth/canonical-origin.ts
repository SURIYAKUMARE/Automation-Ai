import { NextRequest } from 'next/server';

function trustedOrigin(value: string | undefined, production: boolean): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value.trim());
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return;
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (production && local) return;
    if (url.protocol === 'https:' || (local && url.protocol === 'http:')) return url.origin;
  } catch {
    return;
  }
}

/** Use operator-configured origins for all provider callbacks. */
export function getCanonicalAppOrigin(req: NextRequest): string {
  const production = process.env.NODE_ENV === 'production';
  for (const configured of [process.env.APP_URL, process.env.NEXT_PUBLIC_APP_URL]) {
    // A locally hosted production build may have an explicitly configured loopback origin.
    const localBuild = !process.env.VERCEL && ['localhost', '127.0.0.1', '[::1]'].includes(req.nextUrl.hostname);
    const origin = trustedOrigin(configured, production && !localBuild);
    if (origin) return origin;
  }

  for (const deployment of [process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_URL, process.env.NEXT_PUBLIC_VERCEL_URL]) {
    if (!deployment) continue;
    const origin = trustedOrigin('https://' + deployment.trim().replace(/^https?:\/\//, ''), production);
    if (origin) return origin;
  }

  if (!production && ['localhost', '127.0.0.1', '[::1]'].includes(req.nextUrl.hostname)) {
    const origin = trustedOrigin(req.nextUrl.origin, false);
    if (origin) return origin;
  }
  throw new Error('Configure APP_URL with the public HTTPS origin before starting OAuth.');
}
