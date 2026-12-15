const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');

const repoRoot = path.resolve(__dirname, '../..');
const tsCache = new Map();

function loadTs(filePath) {
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(repoRoot, filePath);
  if (tsCache.has(abs)) return tsCache.get(abs).exports;
  const mod = new Module(abs);
  tsCache.set(abs, mod);
  const source = fs.readFileSync(abs, 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: abs,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const localRequire = (spec) => {
    let resolved = spec;
    if (spec.startsWith('@/')) resolved = path.join(repoRoot, spec.slice(2));
    else if (spec.startsWith('.')) resolved = path.resolve(path.dirname(abs), spec);
    if (fs.existsSync(resolved + '.ts')) return loadTs(resolved + '.ts');
    if (fs.existsSync(path.join(resolved, 'index.ts'))) return loadTs(path.join(resolved, 'index.ts'));
    return mod.require(spec);
  };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', outputText);
  fn(mod.exports, localRequire, mod, abs, path.dirname(abs));
  return mod.exports;
}

const { InstagramAdapter } = loadTs('integrations/instagram/instagram.adapter.ts');
const { fetchInstagramReceipt, instagramSubmission } = loadTs('lib/publishing/instagram-receipt.ts');

test('Instagram OAuth uses its own Meta app and replaces scopes with the business configuration', (t) => {
  const values = {
    META_APP_ID: 'shared-facebook-app', META_APP_SECRET: 'shared-secret',
    INSTAGRAM_META_APP_ID: 'instagram-app', INSTAGRAM_META_APP_SECRET: 'instagram-secret',
    INSTAGRAM_META_CONFIG_ID: 'business-configuration',
  };
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  Object.assign(process.env, values);
  const adapter = new InstagramAdapter();
  const options = { redirectUri: 'https://socialflow.example/api/oauth/instagram/callback', state: 'fixture-state' };
  const url = new URL(adapter.getAuthorizationUrl(options));
  assert.equal(url.searchParams.get('client_id'), values.INSTAGRAM_META_APP_ID);
  assert.equal(url.searchParams.get('config_id'), values.INSTAGRAM_META_CONFIG_ID);
  assert.equal(url.searchParams.get('response_type'), 'code');
  assert.equal(url.searchParams.get('override_default_response_type'), 'true');
  assert.equal(url.searchParams.get('redirect_uri'), options.redirectUri);
  assert.equal(url.searchParams.has('scope'), false);

  delete process.env.INSTAGRAM_META_CONFIG_ID;
  assert.throws(() => adapter.getAuthorizationUrl(options), /not configured/);
  delete process.env.INSTAGRAM_META_APP_ID;
  delete process.env.INSTAGRAM_META_APP_SECRET;
  const legacy = new URL(adapter.getAuthorizationUrl(options));
  assert.equal(legacy.searchParams.get('client_id'), values.META_APP_ID);
  assert.match(legacy.searchParams.get('scope'), /instagram_content_publish/);
});
const { FacebookAdapter } = loadTs('integrations/facebook/facebook.adapter.ts');
const { LinkedInAdapter } = loadTs('integrations/linkedin/linkedin.adapter.ts');
const { YouTubeAdapter } = loadTs('integrations/youtube/youtube.adapter.ts');
const { mediaCompatibilityError } = loadTs('lib/publishing/compatibility.ts');

test('InstagramAdapter publishes 2-photo carousel containers and returns permalink', async (t) => {
  let itemCount = 0;
  let carouselChildren = null;
  let carouselType = null;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);

    if (u.pathname.endsWith('/media') && (options?.method || 'GET') === 'POST') {
      const params = new URLSearchParams(String(options.body));
      if (params.get('is_carousel_item') === 'true') {
        itemCount++;
        return Response.json({ id: `child_${itemCount}` });
      }
      carouselType = params.get('media_type');
      carouselChildren = params.get('children');
      return Response.json({ id: 'parent_carousel_1' });
    }
    if (u.pathname.endsWith('/media_publish')) {
      return Response.json({ id: '1790000000999' });
    }
    if (u.searchParams.get('fields') === 'status_code,status' || u.searchParams.get('fields') === 'status_code') {
      return Response.json({ status_code: 'FINISHED' });
    }
    if (u.searchParams.get('fields') === 'permalink') {
      return Response.json({ permalink: 'https://www.instagram.com/p/CAROUSEL123/' });
    }
    return Response.json({});
  });

  const adapter = new InstagramAdapter();
  const result = await adapter.publish({
    accessToken: 'meta-token',
    accountId: '17841400000',
    text: 'Slide 1 and 2 carousel test',
    mediaUrl: 'https://cdn.example/1.jpg',
    mediaType: 'image',
    mediaItems: [
      { url: 'https://cdn.example/1.jpg', type: 'image' },
      { url: 'https://cdn.example/2.jpg', type: 'image' },
    ],
  });

  assert.equal(result.success, true);
  assert.equal(result.externalPostId, '1790000000999');
  assert.equal(result.externalPostUrl, 'https://www.instagram.com/p/CAROUSEL123/');
  assert.equal(itemCount, 2);
  assert.equal(carouselType, 'CAROUSEL');
  assert.equal(carouselChildren, 'child_1,child_2');
});

test('InstagramAdapter maps Meta error code 190 to _401 and routes to graph.instagram.com', async (t) => {
  const hosts = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    hosts.push(new URL(url).host);
    return Response.json({ error: { code: 190, message: 'Invalid OAuth access token' } }, { status: 400 });
  });

  const result = await new InstagramAdapter().publish({
    accessToken: 'expired-ig-token',
    accountId: '17841400000',
    text: 'Hello IG',
    mediaUrl: 'https://cdn.example/1.jpg',
    mediaType: 'image',
    metadata: { apiHost: 'graph.instagram.com' },
  });

  assert.equal(result.success, false);
  assert.equal(result.errorCode, 'IG_CONTAINER_FAILED_401');
  assert.deepEqual(hosts, ['graph.instagram.com']);
});

test('Instagram classifies a container request timeout as a retryable preparation failure', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async (url) => {
    assert.match(new URL(url).pathname, /\/media$/);
    throw new DOMException('Timed out', 'TimeoutError');
  });
  const result = await new InstagramAdapter().publish({
    accessToken: 'test-token', accountId: 'test-account', text: 'A sample video',
    mediaUrl: 'https://example.com/sample.mp4', mediaType: 'video',
  });
  assert.equal(result.success, false);
  assert.equal(result.errorCode, 'IG_CONTAINER_FAILED_503');
  assert.equal(request.mock.callCount(), 1);
});

test('Instagram does not resubmit after an uncertain media publish response', async (t) => {
  let created = 0;
  const submissions = [];
  const checkpointed = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.endsWith('/media')) {
      created++;
      return Response.json({ id: 'sample-container' });
    }
    if (pathname.endsWith('/media_publish')) {
      assert.deepEqual(checkpointed, ['sample-container']);
      submissions.push(new URLSearchParams(options.body).get('creation_id'));
      return Response.json({ error: { code: 9007 } }, { status: 400 });
    }
    if (searchParams.has('fields') && searchParams.get('fields').startsWith('status_code')) {
      return Response.json({ status_code: 'FINISHED' });
    }
    assert.fail('A permalink must only be requested when Instagram returns a media ID');
  });
  const result = await new InstagramAdapter().publish({
    accessToken: 'test-token', accountId: 'test-account', text: 'A sample photo',
    mediaUrl: 'https://example.com/sample.jpg', mediaType: 'image',
    onInstagramSubmit: async (containerId) => { checkpointed.push(containerId); },
  });
  assert.equal(result.success, false);
  assert.equal(result.errorCode, 'IG_PUBLISH_EXCEPTION');
  assert.equal(result.externalPostId, undefined);
  assert.equal(created, 1);
  assert.deepEqual(submissions, ['sample-container']);
});

test('Instagram resolves a published container by an unambiguous caption and time using read-only calls', async (t) => {
  const now = Date.parse('2026-12-14T10:43:50Z');
  const receipt = instagramSubmission('12345', 'Original caption\n\n#Reels', now);
  const item = { id: '24680', caption: 'Original caption\n#Reels', permalink: 'https://www.instagram.com/reel/Sample_1/', timestamp: '2026-12-14T10:43:53Z' };
  let ambiguous = false;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.method, undefined);
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    if (new URL(url).pathname.endsWith('/12345')) return Response.json({ status_code: 'PUBLISHED' });
    return Response.json({ data: ambiguous ? [item, { ...item, id: '24681' }] : [item] });
  });
  const result = await fetchInstagramReceipt('https://graph.facebook.com/v23.0', '123', 'test-token', receipt);
  assert.deepEqual(result, { id: '24680', permalink: item.permalink, publishedAt: '2026-12-14T10:43:53.000Z' });
  ambiguous = true;
  assert.equal(await fetchInstagramReceipt('https://graph.facebook.com/v23.0', '123', 'test-token', receipt), undefined);
  assert.equal(fetchMock.mock.callCount(), 4);
});

test('FacebookAdapter uploads unpublished photos and creates a multi-photo feed post', async (t) => {
  let photoUploadIndex = 0;
  let feedParams = null;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);
    if (u.pathname.endsWith('/photos')) {
      photoUploadIndex++;
      const params = new URLSearchParams(String(options.body));
      assert.equal(params.get('published'), 'false');
      return Response.json({ id: `fb_photo_${photoUploadIndex}` });
    }
    if (u.pathname.endsWith('/feed')) {
      feedParams = new URLSearchParams(String(options.body));
      return Response.json({ id: 'page_post_123' });
    }
    return Response.json({});
  });

  const result = await new FacebookAdapter().publish({
    accessToken: 'page-token',
    accountId: 'page_1',
    text: 'Multi photo post',
    mediaUrl: 'https://cdn.example/1.jpg',
    mediaType: 'image',
    mediaItems: [
      { url: 'https://cdn.example/1.jpg', type: 'image' },
      { url: 'https://cdn.example/2.jpg', type: 'image' },
    ],
  });

  assert.equal(result.success, true);
  assert.equal(result.externalPostId, 'page_post_123');
  assert.equal(photoUploadIndex, 2);
  assert.deepEqual(JSON.parse(feedParams.get('attached_media[0]')), { media_fbid: 'fb_photo_1' });
  assert.deepEqual(JSON.parse(feedParams.get('attached_media[1]')), { media_fbid: 'fb_photo_2' });
});

test('LinkedInAdapter publishes multiImage payload via /rest/images + /rest/posts', async (t) => {
  let imgCounter = 0;
  let postBody = null;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);
    if (u.hostname === 'cdn.example') {
      return new Response(Buffer.from('JPEGDATA'), { headers: { 'content-type': 'image/jpeg' } });
    }
    if (u.pathname === '/rest/images' && u.searchParams.get('action') === 'initializeUpload') {
      imgCounter++;
      return Response.json({
        value: {
          uploadUrl: `https://upload.linkedin.test/put/${imgCounter}`,
          image: `urn:li:image:img_${imgCounter}`,
        },
      });
    }
    if (u.hostname === 'upload.linkedin.test') {
      return new Response(null, { status: 201 });
    }
    if (u.pathname === '/rest/posts') {
      postBody = JSON.parse(options.body);
      return new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:999' } });
    }
    return Response.json({});
  });

  const result = await new LinkedInAdapter().publish({
    accessToken: 'li-token',
    accountId: 'member_1',
    text: 'LinkedIn multi-photo carousel',
    mediaItems: [
      { url: 'https://cdn.example/1.jpg', type: 'image' },
      { url: 'https://cdn.example/2.jpg', type: 'image' },
    ],
  });

  assert.equal(result.success, true);
  assert.equal(result.externalPostId, 'urn:li:share:999');
  assert.equal(imgCounter, 2);
  assert.equal(postBody.content.multiImage.images.length, 2);
  assert.deepEqual(
    postBody.content.multiImage.images.map((i) => i.id),
    ['urn:li:image:img_1', 'urn:li:image:img_2']
  );
});

const youtubeVideo = {
  accessToken: 'yt-token',
  accountId: 'ch_1',
  title: 'My Video',
  text: 'Description',
  youtubePrivacy: 'public',
  mediaUrl: 'https://cdn.example/video.mp4',
  mediaType: 'video',
};

test('YouTube keeps the requested visibility when upload authorization is denied', async (t) => {
  const privacies = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname === '/youtube/v3/channels') return Response.json({ items: [{ id: 'ch_1' }] });
    assert.equal(pathname, '/upload/youtube/v3/videos');
    privacies.push(JSON.parse(options.body).status.privacyStatus);
    return Response.json({ error: { message: 'Upload forbidden' } }, { status: 403 });
  });
  const result = await new YouTubeAdapter().publish(youtubeVideo);
  assert.equal(result.errorCode, 'YOUTUBE_INIT_FAILED_403');
  assert.deepEqual(privacies, ['public']);
});

test('YouTube refuses to upload when the token is for a different channel', async (t) => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [{ id: 'ch_2' }] }));
  const result = await new YouTubeAdapter().publish(youtubeVideo);
  assert.equal(result.errorCode, 'RECONNECT');
  assert.equal(request.mock.callCount(), 1);
});

test('YouTube uploads only to a YouTube resumable session URL', async (t) => {
  let session = 'https://example.com/upload/youtube/v3/videos?upload_id=fixture';
  let uploads = 0;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname, hostname } = new URL(url);
    if (pathname === '/youtube/v3/channels') return Response.json({ items: [{ id: 'ch_1' }] });
    if (options?.method === 'POST') return new Response(null, { headers: { Location: session } });
    if (hostname === 'cdn.example') return new Response('video');
    assert.equal(options.method, 'PUT');
    assert.equal(options.redirect, 'error');
    uploads++;
    return Response.json({ id: 'yt_vid_123', status: { uploadStatus: 'uploaded' } });
  });
  assert.equal((await new YouTubeAdapter().publish(youtubeVideo)).errorCode, 'NO_UPLOAD_URL');
  assert.equal(uploads, 0);
  session = 'https://www.googleapis.com/upload/youtube/v3/videos?upload_id=fixture';
  const result = await new YouTubeAdapter().publish(youtubeVideo);
  assert.equal(result.externalPostId, 'yt_vid_123');
  assert.equal(result.processing, true);
  assert.equal(uploads, 1);
});

test('Instagram Login verifies publishing consent and exchanges and refreshes the professional account token', async (t) => {
  const originalId = process.env.INSTAGRAM_APP_ID;
  const originalSecret = process.env.INSTAGRAM_APP_SECRET;
  process.env.INSTAGRAM_APP_ID = '1234567';
  process.env.INSTAGRAM_APP_SECRET = 'test-instagram-secret';
  t.after(() => {
    if (originalId === undefined) delete process.env.INSTAGRAM_APP_ID;
    else process.env.INSTAGRAM_APP_ID = originalId;
    if (originalSecret === undefined) delete process.env.INSTAGRAM_APP_SECRET;
    else process.env.INSTAGRAM_APP_SECRET = originalSecret;
  });
  const adapter = new InstagramAdapter();
  const redirectUri = 'https://socialflow.example/api/oauth/instagram/callback';
  const authUrl = new URL(adapter.getAuthorizationUrl({ redirectUri, state: 'state', instagramLogin: true }));
  assert.equal(authUrl.origin, 'https://www.instagram.com');
  assert.equal(authUrl.searchParams.get('redirect_uri'), redirectUri);
  const scopes = 'instagram_business_basic,instagram_business_content_publish';
  assert.equal(authUrl.searchParams.get('scope'), scopes);
  let permissions = 'instagram_business_basic';
  const request = t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.origin === 'https://api.instagram.com') {
      assert.equal(options.method, 'POST');
      assert.equal(options.body.get('redirect_uri'), redirectUri);
      return Response.json({ data: [{ access_token: 'short-token', permissions }] });
    }
    assert.equal(url.origin, 'https://graph.instagram.com');
    if (url.pathname === '/access_token') {
      assert.equal(url.searchParams.get('access_token'), 'short-token');
      return Response.json({ access_token: 'long-token', expires_in: 5184000 });
    }
    if (url.pathname === '/refresh_access_token') {
      assert.equal(url.searchParams.get('access_token'), 'long-token');
      return Response.json({ access_token: 'renewed-token', expires_in: 5184000 });
    }
    assert.equal(options.headers.Authorization, 'Bearer long-token');
    return Response.json({ data: [{ user_id: '178900000', username: 'example_creator' }] });
  });
  await assert.rejects(adapter.exchangeCodeForToken('code', redirectUri, { instagramLogin: true }), /Approve Instagram/);
  assert.equal(request.mock.callCount(), 1);
  permissions = scopes;
  const token = await adapter.exchangeCodeForToken('code', redirectUri, { instagramLogin: true });
  assert.equal(token.externalAccountId, '178900000');
  assert.equal(token.rawMetadata.apiHost, 'graph.instagram.com');
  assert.equal(token.refreshToken, 'long-token');
  assert.equal(await adapter.validateToken(token.accessToken, token.externalAccountId, token.rawMetadata), true);
  assert.equal((await adapter.refreshAccessToken(token.refreshToken, token.rawMetadata)).refreshToken, 'renewed-token');
});

test('mediaCompatibilityError enforces multi-image limits cleanly across platforms', () => {
  const validPhotos = [
    { mime_type: 'image/jpeg', media_type: 'image', width: 1080, height: 1080 },
    { mime_type: 'image/png', media_type: 'image', width: 1080, height: 1350 },
  ];

  assert.equal(mediaCompatibilityError('instagram', validPhotos), null);
  assert.equal(mediaCompatibilityError('facebook', validPhotos), null);
  assert.equal(mediaCompatibilityError('linkedin', validPhotos), null);
  assert.ok(mediaCompatibilityError('youtube', validPhotos)?.includes('YouTube requires a video'));

  const elevenPhotos = Array.from({ length: 11 }, () => validPhotos[0]);
  assert.ok(mediaCompatibilityError('instagram', elevenPhotos)?.includes('at most 10'));
  assert.ok(mediaCompatibilityError('facebook', elevenPhotos)?.includes('at most 10'));
  assert.ok(mediaCompatibilityError('linkedin', elevenPhotos)?.includes('at most 10'));

  const mixed = [
    validPhotos[0],
    { mime_type: 'video/mp4', media_type: 'video', width: 1920, height: 1080, video_codec: 'h264' },
  ];
  assert.ok(mediaCompatibilityError('instagram', mixed)?.includes('only support photos'));
});
