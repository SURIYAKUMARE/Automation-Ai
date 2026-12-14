const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { registerHooks } = require('node:module');
const { pathToFileURL } = require('node:url');
const { matchesOAuthState, newOAuthState } = require('../../lib/auth/oauth-state.ts');
const { encryptToken, decryptToken } = require('../../lib/security/encryption.ts');
const aliasHook = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/publishing/compatibility') {
      return nextResolve(pathToFileURL(require.resolve('../../lib/publishing/compatibility.ts')).href, context);
    }
    return nextResolve(specifier, context);
  },
});
const { GeminiAnalysisResultSchema, generateSocialContent } = require('../../lib/ai/gemini.ts');
aliasHook.deregister();

test('OAuth state matches only the browser-bound value', () => {
  const state = newOAuthState();
  assert.equal(matchesOAuthState(state, state), true);
  assert.equal(matchesOAuthState(state, newOAuthState()), false);
  assert.equal(matchesOAuthState(state, undefined), false);
  assert.equal(matchesOAuthState('é'.repeat(43), state), false);
});

test('stored tokens require the configured key and reject tampering', () => {
  const previous = process.env.TOKEN_ENCRYPTION_KEY;
  try {
    process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    const cipher = encryptToken('provider token');
    assert.equal(decryptToken(cipher), 'provider token');
    const fields = cipher.split(':');
    fields[1] = 'f'.repeat(32);
    assert.throws(() => decryptToken(fields.join(':')));
    delete process.env.TOKEN_ENCRYPTION_KEY;
    assert.throws(() => encryptToken('provider token'), /encryption key/);
  } finally {
    if (previous === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
    else process.env.TOKEN_ENCRYPTION_KEY = previous;
  }
});

test('planned token rotation only accepts an explicitly configured private previous key', () => {
  const current = process.env.TOKEN_ENCRYPTION_KEY;
  const previous = process.env.TOKEN_ENCRYPTION_PREVIOUS_KEY;
  try {
    const oldKey = randomBytes(32).toString('hex');
    process.env.TOKEN_ENCRYPTION_KEY = oldKey;
    const oldToken = encryptToken('legacy provider grant');
    process.env.TOKEN_ENCRYPTION_KEY = randomBytes(32).toString('hex');
    delete process.env.TOKEN_ENCRYPTION_PREVIOUS_KEY;
    assert.throws(() => decryptToken(oldToken));
    process.env.TOKEN_ENCRYPTION_PREVIOUS_KEY = oldKey;
    assert.equal(decryptToken(oldToken), 'legacy provider grant');
  } finally {
    if (current === undefined) delete process.env.TOKEN_ENCRYPTION_KEY;
    else process.env.TOKEN_ENCRYPTION_KEY = current;
    if (previous === undefined) delete process.env.TOKEN_ENCRYPTION_PREVIOUS_KEY;
    else process.env.TOKEN_ENCRYPTION_PREVIOUS_KEY = previous;
  }
});

test('Gemini schema preserves selected captions and rejects empty copy', () => {
  const schema = GeminiAnalysisResultSchema;
  const data = schema.parse({ summary: 'A poster', platforms: {
    facebook: { caption: 'Pick a design.', hashtags: ['design', '#design'], alternatives: ['Pick this look.', 'Choose a layout.'] },
  } });
  assert.deepEqual(data.platforms.facebook.hashtags, ['#design']);
  assert.equal(data.platforms.facebook.character_count, 'Pick a design.'.length);
  assert.equal(schema.safeParse({ ...data, platforms: { facebook: { caption: '  ', hashtags: [] } } }).success, false);
});

test('Media generation retries missing and overlong headlines without substituting the summary', async (t) => {
  const previous = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-key';
  t.after(() => {
    if (previous === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = previous;
  });

  const titles = [undefined, 'A long description of a promotional poster '.repeat(4), 'Gemini Side Quest IRL'];
  const request = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.ok(body.generationConfig.responseSchema.properties.platforms.properties.instagram.required.includes('title'));
    const output = {
      summary: 'A promotional poster about the Gemini Side Quest competition',
      media_review: { readable: true, observations: ['The poster reads Gemini Side Quest IRL'] },
      platforms: { instagram: { caption: 'Take on the Gemini Side Quest IRL.', title: titles.shift() } },
    };
    return Response.json({ candidates: [{ content: { parts: [{ text: JSON.stringify(output) }] } }] });
  });

  const result = await generateSocialContent({
    mediaBuffer: Buffer.from([0xff, 0xd8, 0xff]),
    mimeType: 'image/jpeg',
    targetPlatforms: ['instagram'],
  });
  assert.equal(request.mock.callCount(), 3);
  assert.equal(result.platforms.instagram.title, 'Gemini Side Quest IRL');
});
