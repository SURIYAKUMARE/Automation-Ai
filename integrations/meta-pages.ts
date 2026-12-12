export type MetaPage = {
  id: string;
  name: string;
  access_token?: string;
  tasks?: string[];
};

export function canPublishToMetaPage(page: MetaPage) {
  const publishingTasks = ['CREATE_CONTENT', 'MANAGE', 'PROFILE_PLUS_CREATE_CONTENT', 'PROFILE_PLUS_FULL_CONTROL', 'PROFILE_PLUS_MANAGE'];
  return page.tasks === undefined || page.tasks.some((task) => publishingTasks.includes(task));
}

export async function listMetaPages<T extends MetaPage>(version: string, fields: string, userToken: string) {
  const url = new URL(`https://graph.facebook.com/${version}/me/accounts`);
  url.searchParams.set('fields', fields);
  url.searchParams.set('limit', '100');
  const signal = AbortSignal.timeout(20_000);
  const pages = new Map<string, T>();
  const seenCursors = new Set<string>();

  for (;;) {
    const response = await fetch(url, { headers: { Authorization: `Bearer ${userToken}` }, signal });
    if (!response.ok) throw new Error('Meta could not retrieve the Facebook Pages.');
    const result: { data: T[]; paging?: { next?: string; cursors?: { after?: string } } } = await response.json();
    for (const page of result.data) pages.set(page.id, page);
    if (!result.paging?.next) return [...pages.values()];
    const cursor = result.paging.cursors?.after;
    if (!cursor || seenCursors.has(cursor)) throw new Error('Meta returned invalid Page pagination.');
    seenCursors.add(cursor);
    url.searchParams.set('after', cursor);
  }
}
