import { createHash } from 'node:crypto';

export const instagramSubmissionPrefix = 'instagram-container:';

export function instagramCaptionDigest(caption: string) {
  return createHash('sha256').update(caption.normalize('NFC').replace(/\s+/gu, ' ').trim()).digest('hex');
}

export function instagramSubmission(containerId: string, caption: string, submittedAt = Date.now()) {
  return `${instagramSubmissionPrefix}${containerId}:${submittedAt}:${instagramCaptionDigest(caption)}`;
}

export function readInstagramSubmission(receipt: string) {
  const match = /^instagram-container:(\d+):(\d{13}):([a-f0-9]{64})$/.exec(receipt);
  if (!match) return null;
  return { containerId: match[1], submittedAt: Number(match[2]), digest: match[3] };
}

export function instagramPermalink(value: unknown) {
  if (typeof value !== 'string') return;
  const url = URL.parse(value);
  if (url?.protocol === 'https:' && ['instagram.com', 'www.instagram.com'].includes(url.host) &&
      /^\/(?:p|reel|tv)\/[\w-]+\/?$/.test(url.pathname)) return url.origin + url.pathname;
}

export function instagramGraphBase(metadata?: Record<string, unknown>) {
  const host = metadata?.apiHost === 'graph.instagram.com' ? 'graph.instagram.com' : 'graph.facebook.com';
  return `https://${host}/${process.env.META_GRAPH_VERSION || 'v23.0'}`;
}

type InstagramMedia = { id?: string; permalink?: string; caption?: string; timestamp?: string };
const matchWindow = 120_000;

export function matchingInstagramMedia(items: InstagramMedia[], submission: NonNullable<ReturnType<typeof readInstagramSubmission>>) {
  return items.filter((item) => {
    const timestamp = Date.parse(item.timestamp ?? '');
    return timestamp >= submission.submittedAt - 2000 && timestamp <= submission.submittedAt + matchWindow &&
      instagramCaptionDigest(item.caption ?? '') === submission.digest;
  });
}

export function overlappingInstagramSubmissions(receipt: string, other: string) {
  const a = readInstagramSubmission(receipt);
  const b = readInstagramSubmission(other);
  return Boolean(a && b && a.digest === b.digest && Math.abs(a.submittedAt - b.submittedAt) <= matchWindow + 2000);
}

export async function fetchInstagramReceipt(base: string, accountId: string, token: string, receipt: string) {
  const signal = AbortSignal.timeout(8000);
  async function read(path: string, params: Record<string, string>) {
    const url = `${base}/${path}?${new URLSearchParams(params)}`;
    const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal });
    return response.ok ? response.json() : null;
  }
  const pending = readInstagramSubmission(receipt);
  let media: InstagramMedia | null = null;
  if (pending) {
    const container = await read(pending.containerId, { fields: 'status_code' });
    if (container?.status_code !== 'PUBLISHED') return;
    const feed = await read(`${encodeURIComponent(accountId)}/media`, { fields: 'id,caption,permalink,timestamp', limit: '50' });
    const items: InstagramMedia[] = feed?.data ?? [];
    if (feed?.paging?.next && !items.some((item) => Date.parse(item.timestamp ?? '') < pending.submittedAt - 2000)) return;
    const matches = matchingInstagramMedia(items, pending);
    if (matches.length === 1) media = matches[0];
  } else if (/^\d+$/.test(receipt)) {
    media = await read(receipt, { fields: 'id,permalink,timestamp' });
    if (media?.id !== receipt) return;
  }
  const permalink = instagramPermalink(media?.permalink);
  if (permalink && media?.id && /^\d+$/.test(media.id)) {
    const timestamp = Date.parse(media.timestamp ?? '');
    return { id: media.id, permalink, publishedAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : new Date().toISOString() };
  }
}
