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
