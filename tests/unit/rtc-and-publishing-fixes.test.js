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
  mod.paths = Module._nodeModulePaths(path.dirname(abs));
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

const { YouTubeAdapter } = loadTs('integrations/youtube/youtube.adapter.ts');
const { FacebookAdapter } = loadTs('integrations/facebook/facebook.adapter.ts');
const { generateSocialContent } = loadTs('lib/ai/gemini.ts');
const { requestOpenWaPairingCode } = loadTs('lib/whatsapp/openwa.ts');
const { RATHINAM_DEFAULT_AUTO_TAGS } = loadTs('lib/branding/rathinam.ts');

test('YouTubeAdapter sanitizes angle brackets and # prefixes in title, description, and tags', async (t) => {
  let sentBody = null;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);
    if (u.pathname === '/youtube/v3/channels') return Response.json({ items: [{ id: 'ch_1' }] });
    if (u.pathname === '/upload/youtube/v3/videos' && options?.method === 'POST') {
      sentBody = JSON.parse(options.body);
      return Response.json({ error: { message: 'Stop after init inspection' } }, { status: 400 });
    }
    assert.fail('Unexpected fetch: ' + url);
  });

  const result = await new YouTubeAdapter().publish({
    accessToken: 'yt-token',
    accountId: 'ch_1',
    title: 'RTC <Hackathon> 2026 Highlights!',
    text: 'Watch our <engineering> students build live prototypes.',
    tags: ['#RathinamTechnicalCampus', '#RTC', '<Invalid>', 'RTC', 'Coimbatore'],
    youtubePrivacy: 'unlisted',
    mediaUrl: 'https://cdn.example/video.mp4',
    mediaType: 'video',
  });

  assert.equal(result.success, false);
  assert.equal(sentBody.snippet.title, 'RTC Hackathon 2026 Highlights!');
  assert.equal(sentBody.snippet.description, 'Watch our engineering students build live prototypes.');
  assert.deepEqual(sentBody.snippet.tags, ['RathinamTechnicalCampus', 'RTC', 'Invalid', 'Coimbatore']);
});

test('FacebookAdapter does not re-download media after 401/190 auth failure', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls++;
    assert.match(String(url), /graph\.facebook\.com/);
    return Response.json({ error: { code: 190, message: 'Invalid OAuth access token.' } }, { status: 401 });
  });

  const result = await new FacebookAdapter().publish({
    accessToken: 'expired-token',
    accountId: 'page_1',
    text: 'Campus recap',
    mediaUrl: 'https://cdn.example/photo.jpg',
    mediaType: 'image',
  });

  assert.equal(result.success, false);
  assert.equal(result.errorCode, 'FB_PUBLISH_FAILED_401');
  assert.equal(calls, 1);
});

test('generateSocialContent defaults to detailed professional captions and includes RTC hashtag guidance', async (t) => {
  const prev = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'fixture-key';
  t.after(() => {
    if (prev === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prev;
  });

  let promptSent = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    promptSent = body.contents[0].parts[0].text;
    return Response.json({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              summary: 'RTC Hackathon update',
              platforms: {
                instagram: {
                  caption: 'Professional multi-paragraph hackathon recap.',
                  title: 'RTC Hackathon Highlights',
                  hashtags: [...RATHINAM_DEFAULT_AUTO_TAGS],
                  alternatives: [],
                },
              },
            }),
          }],
        },
      }],
    });
  });

  await generateSocialContent({
    userPrompt: 'Annual engineering hackathon showcase',
    targetPlatforms: ['instagram'],
  });

  assert.match(promptSent, /180–280 words/);
  assert.match(promptSent, /#RathinamTechnicalCampus/);
  assert.match(promptSent, /#RTC/);
});

test('OpenWA pairing code supports qr status on hosted HTTPS gateways', async (t) => {
  const prevUrl = process.env.OPENWA_API_URL;
  const prevKey = process.env.OPENWA_API_KEY;
  process.env.OPENWA_API_URL = 'https://openwa.example.com';
  process.env.OPENWA_API_KEY = 'fixture-secret';
  t.after(() => {
    if (prevUrl === undefined) delete process.env.OPENWA_API_URL;
    else process.env.OPENWA_API_URL = prevUrl;
    if (prevKey === undefined) delete process.env.OPENWA_API_KEY;
    else process.env.OPENWA_API_KEY = prevKey;
  });

  const { createHash } = require('node:crypto');
  const owner = 'user-123';
  const expectedPrefix = 'ss-' + createHash('sha256').update(owner).digest('hex').slice(0, 20) + '-';

  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);
    assert.equal(u.origin, 'https://openwa.example.com');
    if (options.method === 'GET' || !options.method) {
      return Response.json([{ id: 'dev-1', name: expectedPrefix + 'phone', status: 'qr' }]);
    }
    if (u.pathname.endsWith('/pairing-code')) {
      return Response.json({ pairingCode: '1234-5678' });
    }
    assert.fail('Unexpected OpenWA call: ' + url);
  });

  const res = await requestOpenWaPairingCode(owner, 'dev-1', '919876543210');
  assert.equal(res.pairingCode, '1234-5678');
});

test('Instagram webhook accepts INSTAGRAM_META_APP_SECRET and Facebook comments validates postId', async (t) => {
  const { NextRequest } = require('next/server');
  const crypto = require('node:crypto');
  const igWebhook = loadTs('app/api/webhooks/instagram/route.ts');
  const fbComments = loadTs('app/api/facebook/comments/route.ts');

  const prevMeta = process.env.META_APP_SECRET;
  const prevIgMeta = process.env.INSTAGRAM_META_APP_SECRET;
  delete process.env.META_APP_SECRET;
  process.env.INSTAGRAM_META_APP_SECRET = 'ig-meta-secret-fixture';
  t.after(() => {
    if (prevMeta === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = prevMeta;
    if (prevIgMeta === undefined) delete process.env.INSTAGRAM_META_APP_SECRET;
    else process.env.INSTAGRAM_META_APP_SECRET = prevIgMeta;
  });

  const payload = JSON.stringify({ object: 'instagram', entry: [] });
  const sig = 'sha256=' + crypto.createHmac('sha256', 'ig-meta-secret-fixture').update(payload, 'utf8').digest('hex');
  const hookRes = await igWebhook.POST(
    new NextRequest('https://app.example/api/webhooks/instagram', {
      method: 'POST',
      headers: { 'x-hub-signature-256': sig },
      body: payload,
    })
  );
  assert.equal(hookRes.status, 200);

  const badCommentRes = await fbComments.GET(
    new NextRequest('https://app.example/api/facebook/comments?postId=../../me/accounts')
  );
  assert.equal(badCommentRes.status, 400);
});

test('Instagram carousel and Facebook album upload multiple photos concurrently while preserving order', async (t) => {
  const { InstagramAdapter } = loadTs('integrations/instagram/instagram.adapter.ts');
  let igActive = 0;
  let igPeak = 0;
  let igChildrenParam = '';
  let fbActive = 0;
  let fbPeak = 0;
  let fbAttached = [];

  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const u = new URL(url);
    const body = typeof options?.body === 'string' ? new URLSearchParams(options.body) : null;
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/ig-1/media')) {
      if (body?.get('is_carousel_item') === 'true') {
        const imgUrl = body.get('image_url') || '';
        const idx = imgUrl.match(/slide-(\d)/)?.[1] || '0';
        igActive++;
        igPeak = Math.max(igPeak, igActive);
        await new Promise((r) => setTimeout(r, idx === '0' ? 40 : 10));
        igActive--;
        return Response.json({ id: `child-${idx}` });
      }
      igChildrenParam = body?.get('children') || '';
      return Response.json({ id: 'carousel-parent' });
    }
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/ig-1/media_publish')) {
      return Response.json({ id: '178900001' });
    }
    if (u.hostname === 'graph.facebook.com' && /\/(child-\d|carousel-parent|178900001)$/.test(u.pathname)) {
      return Response.json({ status_code: 'FINISHED', permalink: 'https://www.instagram.com/p/carousel1/' });
    }
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/fb-1/photos')) {
      const imgUrl = body?.get('url') || '';
      const idx = imgUrl.match(/slide-(\d)/)?.[1] || '0';
      fbActive++;
      fbPeak = Math.max(fbPeak, fbActive);
      await new Promise((r) => setTimeout(r, idx === '0' ? 40 : 10));
      fbActive--;
      return Response.json({ id: `fb-photo-${idx}` });
    }
    if (u.hostname === 'graph.facebook.com' && u.pathname.endsWith('/fb-1/feed')) {
      fbAttached = [];
      for (let i = 0; body?.has(`attached_media[${i}]`); i++) {
        fbAttached.push(JSON.parse(body.get(`attached_media[${i}]`)));
      }
      return Response.json({ id: 'fb-1_999' });
    }
    assert.fail('Unexpected fetch: ' + url);
  });

  const mediaItems = [0, 1, 2].map((i) => ({ url: `https://cdn.example/slide-${i}.jpg`, type: 'image' }));
  const [igRes, fbRes] = await Promise.all([
    new InstagramAdapter().publish({ accessToken: 'ig-tok', accountId: 'ig-1', text: 'Carousel', mediaItems }),
    new FacebookAdapter().publish({ accessToken: 'fb-tok', accountId: 'fb-1', text: 'Album', mediaItems }),
  ]);

  assert.equal(igRes.success, true);
  assert.ok(igPeak >= 2, `Expected concurrent IG child uploads, peak was ${igPeak}`);
  assert.equal(igChildrenParam, 'child-0,child-1,child-2');

  assert.equal(fbRes.success, true);
  assert.ok(fbPeak >= 2, `Expected concurrent FB photo uploads, peak was ${fbPeak}`);
  assert.deepEqual(fbAttached.map((m) => m.media_fbid), ['fb-photo-0', 'fb-photo-1', 'fb-photo-2']);
});

