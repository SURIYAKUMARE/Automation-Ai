const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  createOpenWaSession, getOpenWaStatus, getOpenWaSessionQR, controlOpenWaSession,
  requestOpenWaPairingCode, sendOpenWaMessage,
} = require('../../lib/whatsapp/openwa.ts');

function configure(t, url) {
  const previousUrl = process.env.OPENWA_API_URL;
  const previousKey = process.env.OPENWA_API_KEY;
  process.env.OPENWA_API_URL = url;
  process.env.OPENWA_API_KEY = 'fixture-only';
  t.after(() => {
    if (previousUrl === undefined) delete process.env.OPENWA_API_URL;
    else process.env.OPENWA_API_URL = previousUrl;
    if (previousKey === undefined) delete process.env.OPENWA_API_KEY;
    else process.env.OPENWA_API_KEY = previousKey;
  });
}

test('hosted WhatsApp ignores localhost configuration', async (t) => {
  configure(t, 'http://localhost:2785');
  const fetchMock = t.mock.method(globalThis, 'fetch', async () => assert.fail('No gateway request expected'));
  const result = await getOpenWaStatus('alice');
  assert.equal(result.online, false);
  assert.equal(result.configured, false);
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('hosted WhatsApp scopes device status, QR, pairing, actions and sends to their account', async (t) => {
  configure(t, 'http://openwa:2785');
  const sessions = [];
  const mutations = [];
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, 'http://openwa:2785');
    assert.equal(options.headers['X-Api-Key'], 'fixture-only');
    assert.equal(options.redirect, 'error');
    if (url.pathname === '/api/sessions' && options.method === 'GET') return Response.json(sessions);
    mutations.push(url.pathname);
    if (url.pathname === '/api/sessions') {
      const body = JSON.parse(options.body);
      const device = { id: 'device-' + (sessions.length + 1), name: body.name, status: 'qr_ready' };
      sessions.push(device);
      return Response.json(device, { status: 201 });
    }
    if (url.pathname.endsWith('/qr')) return Response.json({ qrCode: 'data:image/png;base64,AAAA' });
    if (url.pathname.endsWith('/pairing-code')) return Response.json({ pairingCode: 'ABCDEFGH' });
    if (url.pathname.endsWith('/start')) return new Response(null, { status: 204 });
    if (url.pathname.endsWith('/send-text')) {
      assert.deepEqual(JSON.parse(options.body), { chatId: '919876543210@c.us', text: 'Hello' });
      return Response.json({ messageId: 'upstream-id' });
    }
    return assert.fail('Unexpected gateway path ' + url.pathname);
  });

  const alice = await createOpenWaSession('alice', 'My Phone');
  const bob = await createOpenWaSession('bob', 'My Phone');
  assert.equal(alice.name, 'my-phone');
  assert.notEqual(sessions[0].name, sessions[1].name);
  assert.deepEqual((await getOpenWaStatus('alice')).sessions.map((item) => item.id), [alice.id]);
  for (const operation of [
    () => getOpenWaSessionQR('alice', bob.id),
    () => requestOpenWaPairingCode('alice', bob.id, '919123456789'),
    () => controlOpenWaSession('alice', bob.id, 'logout'),
    () => sendOpenWaMessage({ userId: 'alice', sessionId: bob.id, phoneNumber: '919876543210', message: 'Hello' }),
  ]) await assert.rejects(operation(), { status: 404 });
  assert.deepEqual(mutations, ['/api/sessions', '/api/sessions']);

  await controlOpenWaSession('alice', alice.id, 'start');
  assert.match((await getOpenWaSessionQR('alice', alice.id)).qrCode, /^data:image\/png/);
  assert.equal((await requestOpenWaPairingCode('alice', alice.id, '919123456789')).pairingCode, 'ABCDEFGH');
  sessions[0].status = 'ready';
  const result = await sendOpenWaMessage({ userId: 'alice', phoneNumber: '919876543210', message: 'Hello' });
  assert.equal(result.messageId, 'upstream-id');
  assert.equal(result.delivered, undefined);
});
