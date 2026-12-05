const { test } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const ts = require('typescript');
const { NextRequest } = require('next/server');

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
    if (fs.existsSync(resolved + '.tsx')) return loadTs(resolved + '.tsx');
    if (fs.existsSync(path.join(resolved, 'index.ts'))) return loadTs(path.join(resolved, 'index.ts'));
    return mod.require(spec);
  };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', outputText);
  fn(mod.exports, localRequire, mod, abs, path.dirname(abs));
  return mod.exports;
}

const { createSessionToken } = loadTs('lib/auth/session.ts');
const { generateStructuredJson } = loadTs('lib/ai/gemini.ts');
const { sendWhatsAppCloudMessage, getTransmissionLogs } = loadTs('lib/whatsapp/cloud.ts');
const {
  ALL_RATHINAM_HASHTAGS,
  RATHINAM_BRAND_PRESET,
  RATHINAM_DEFAULT_AUTO_TAGS,
  mergeHashtags,
  parseHashtagList,
  toggleHashtag,
} = loadTs('lib/branding/rathinam.ts');
const validateMediaRoute = loadTs('app/api/media/validate/route.ts');
const postIdeasRoute = loadTs('app/api/ai/post-ideas/route.ts');
const scriptsRoute = loadTs('app/api/ai/scripts/route.ts');
const resetPasswordRoute = loadTs('app/api/auth/reset-password/route.ts');
const whatsappWebhookRoute = loadTs('app/api/webhooks/whatsapp/route.ts');
const instagramWebhookRoute = loadTs('app/api/webhooks/instagram/route.ts');

function makeSessionCookie(t) {
  const prev = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef';
  t.after(() => {
    if (prev === undefined) delete process.env.SESSION_SECRET;
    else process.env.SESSION_SECRET = prev;
  });
  const token = createSessionToken({
    id: '11111111-1111-4111-a111-111111111111',
    email: 'creator@example.com',
    name: 'Creator',
    role: 'user',
    createdAt: new Date().toISOString(),
  });
  return `socialsync_session=${token}`;
}

test('POST /api/media/validate enforces session auth and validates carousel limits + webp', async (t) => {
  const unauthReq = new NextRequest('http://localhost:3000/api/media/validate', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mimeType: 'image/jpeg', sizeBytes: 1024 }),
  });
  const unauthRes = await validateMediaRoute.POST(unauthReq);
  assert.equal(unauthRes.status, 401);

  const cookie = makeSessionCookie(t);

  const webpReq = new NextRequest('http://localhost:3000/api/media/validate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      mimeType: 'image/webp',
      sizeBytes: 2 * 1024 * 1024,
      width: 1080,
      height: 1080,
      itemCount: 3,
      platforms: ['instagram', 'facebook', 'linkedin'],
    }),
  });
  const webpRes = await validateMediaRoute.POST(webpReq);
  assert.equal(webpRes.status, 200);
  const webpBody = await webpRes.json();
  assert.equal(webpBody.isValid, true);
  assert.ok(webpBody.warnings.some((w) => /JPEG/i.test(w)));

  const overflowReq = new NextRequest('http://localhost:3000/api/media/validate', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      mimeType: 'image/jpeg',
      sizeBytes: 1024 * 1024,
      itemCount: 11,
      platforms: ['instagram'],
    }),
  });
  const overflowBody = await (await validateMediaRoute.POST(overflowReq)).json();
  assert.equal(overflowBody.isValid, false);
  assert.ok(overflowBody.errors.some((e) => /10 photos/i.test(e)));
});

test('POST /api/ai/post-ideas rejects unauthenticated requests cleanly', async () => {
  const req = new NextRequest('http://localhost:3000/api/ai/post-ideas', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ niche: 'SaaS founders' }),
  });
  const res = await postIdeasRoute.POST(req);
  assert.equal(res.status, 401);
});

test('POST /api/auth/reset-password enforces trusted origin and password strength', async () => {
  const untrustedReq = new NextRequest('http://localhost:3000/api/auth/reset-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ accessToken: 'tok_1234567890', password: 'newpassword123' }),
  });
  assert.equal((await resetPasswordRoute.POST(untrustedReq)).status, 403);

  const weakReq = new NextRequest('http://localhost:3000/api/auth/reset-password', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
    body: JSON.stringify({ accessToken: 'tok_1234567890', password: '123' }),
  });
  assert.equal((await resetPasswordRoute.POST(weakReq)).status, 400);
});

test('WhatsApp & Instagram webhooks fail closed without secrets and verify valid HMAC signatures', async () => {
  const prevSecret = process.env.META_APP_SECRET;
  const prevWaToken = process.env.META_WHATSAPP_VERIFY_TOKEN;
  const prevIgToken = process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
  try {
    delete process.env.META_WHATSAPP_VERIFY_TOKEN;
    delete process.env.META_WEBHOOK_VERIFY_TOKEN;
    delete process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
    delete process.env.META_APP_SECRET;

    const waUnconfiguredGet = await whatsappWebhookRoute.GET(
      new NextRequest('http://localhost:3000/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=any&hub.challenge=123')
    );
    assert.equal(waUnconfiguredGet.status, 500);

    const igUnconfiguredGet = await instagramWebhookRoute.GET(
      new NextRequest('http://localhost:3000/api/webhooks/instagram?hub.mode=subscribe&hub.verify_token=any&hub.challenge=123')
    );
    assert.equal(igUnconfiguredGet.status, 500);

    process.env.META_APP_SECRET = 'super_secret_app_key_for_hmac_testing';
    process.env.META_WHATSAPP_VERIFY_TOKEN = 'wa_verify_123';

    const waValidGet = await whatsappWebhookRoute.GET(
      new NextRequest('http://localhost:3000/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wa_verify_123&hub.challenge=987654')
    );
    assert.equal(waValidGet.status, 200);
    assert.equal(await waValidGet.text(), '987654');

    const unsignedPost = await whatsappWebhookRoute.POST(
      new NextRequest('http://localhost:3000/api/webhooks/whatsapp', { method: 'POST', body: '{}' })
    );
    assert.equal(unsignedPost.status, 401);

    const payload = JSON.stringify({
      entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.1', recipient_id: '15550001111', status: 'delivered' }] } }] }],
    });
    const sig = 'sha256=' + crypto.createHmac('sha256', process.env.META_APP_SECRET).update(payload, 'utf8').digest('hex');
    const signedPost = await whatsappWebhookRoute.POST(
      new NextRequest('http://localhost:3000/api/webhooks/whatsapp', {
        method: 'POST',
        headers: { 'x-hub-signature-256': sig },
        body: payload,
      })
    );
    assert.equal(signedPost.status, 200);
  } finally {
    if (prevSecret === undefined) delete process.env.META_APP_SECRET;
    else process.env.META_APP_SECRET = prevSecret;
    if (prevWaToken === undefined) delete process.env.META_WHATSAPP_VERIFY_TOKEN;
    else process.env.META_WHATSAPP_VERIFY_TOKEN = prevWaToken;
    if (prevIgToken === undefined) delete process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN;
    else process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN = prevIgToken;
  }
});

test('sendWhatsAppCloudMessage never fabricates delivery without Meta credentials and uses v23.0 when configured', async (t) => {
  assert.ok(Array.isArray(getTransmissionLogs()));
  const prevPhone = process.env.META_WHATSAPP_PHONE_ID;
  const prevToken = process.env.META_WHATSAPP_TOKEN;
  delete process.env.META_WHATSAPP_PHONE_ID;
  delete process.env.META_WHATSAPP_TOKEN;
  t.after(() => {
    if (prevPhone === undefined) delete process.env.META_WHATSAPP_PHONE_ID;
    else process.env.META_WHATSAPP_PHONE_ID = prevPhone;
    if (prevToken === undefined) delete process.env.META_WHATSAPP_TOKEN;
    else process.env.META_WHATSAPP_TOKEN = prevToken;
  });

  await assert.rejects(
    () => sendWhatsAppCloudMessage({ phoneNumber: '+15550109999', message: 'Hello' }),
    /not configured/i
  );

  let calledUrl = '';
  t.mock.method(globalThis, 'fetch', async (url) => {
    calledUrl = String(url);
    return Response.json({ messages: [{ id: 'wamid.REAL_1' }] });
  });
  process.env.META_WHATSAPP_PHONE_ID = '999888777';
  process.env.META_WHATSAPP_TOKEN = 'wa-token';

  const result = await sendWhatsAppCloudMessage({ phoneNumber: '+15550109999', message: 'Real delivery' });
  assert.equal(result.success, true);
  assert.equal(result.messageId, 'wamid.REAL_1');
  assert.ok(calledUrl.includes('/v23.0/999888777/messages'));
});

test('generateStructuredJson falls back cleanly to OpenAI JSON completion when configured', async (t) => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevGeminiList = process.env.GEMINI_API_KEYS;
  const prevOpenAI = process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEYS;
  process.env.OPENAI_API_KEY = 'sk-test-key';
  t.after(() => {
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    if (prevGeminiList === undefined) delete process.env.GEMINI_API_KEYS;
    else process.env.GEMINI_API_KEYS = prevGeminiList;
    if (prevOpenAI === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAI;
  });

  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [{ message: { content: '```json\n{"ideas":["Hook 1","Hook 2"]}\n```' } }],
    })
  );

  const res = await generateStructuredJson('Give 2 hooks', (val) => {
    assert.ok(Array.isArray(val.ideas) && val.ideas.length === 2);
    return val;
  });
  assert.equal(res.source, 'OpenAI');
  assert.deepEqual(res.data.ideas, ['Hook 1', 'Hook 2']);
});

test('Rathinam Technical Campus brand suite deduplicates tags, respects 30-tag IG cap, and toggles cleanly', () => {
  assert.equal(RATHINAM_BRAND_PRESET.organization, 'Rathinam Technical Campus');
  assert.equal(RATHINAM_BRAND_PRESET.timezone, 'Asia/Kolkata');
  assert.ok(ALL_RATHINAM_HASHTAGS.includes('#RathinamTechnicalCampus'));
  assert.ok(ALL_RATHINAM_HASHTAGS.includes('#RTCCoimbatore'));
  assert.ok(ALL_RATHINAM_HASHTAGS.length <= 30);

  const merged = mergeHashtags('#tech #rathinamtechnicalcampus #coimbatore', ALL_RATHINAM_HASHTAGS, 30, true);
  const parsed = parseHashtagList(merged);
  assert.ok(parsed.length <= 30);
  assert.equal(parsed[0], '#RathinamTechnicalCampus');
  assert.equal(parsed.filter((t) => t.toLowerCase() === '#rathinamtechnicalcampus').length, 1);

  const removed = toggleHashtag(merged, '#RTC');
  assert.equal(parseHashtagList(removed).some((t) => t.toLowerCase() === '#rtc'), false);
  const addedBack = toggleHashtag(removed, 'RTC');
  assert.equal(parseHashtagList(addedBack).some((t) => t.toLowerCase() === '#rtc'), true);
});

test('POST /api/ai/scripts injects #RathinamTechnicalCampus tags when campus topic is provided', async (t) => {
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevGeminiList = process.env.GEMINI_API_KEYS;
  const prevOpenAI = process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEYS;
  delete process.env.OPENAI_API_KEY;
  t.after(() => {
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    if (prevGeminiList === undefined) delete process.env.GEMINI_API_KEYS;
    else process.env.GEMINI_API_KEYS = prevGeminiList;
    if (prevOpenAI === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = prevOpenAI;
  });

  const cookie = makeSessionCookie(t);
  const req = new NextRequest('http://localhost:3000/api/ai/scripts', {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({
      topic: 'Rathinam Technical Campus Hackathon 2026',
      platform: 'instagram',
    }),
  });
  const res = await scriptsRoute.POST(req);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.success, true);
  for (const tag of RATHINAM_DEFAULT_AUTO_TAGS) {
    assert.ok(body.script.hashtags.includes(tag), `Expected ${tag} in script hashtags`);
  }
});
