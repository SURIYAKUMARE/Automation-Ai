const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const moduleUrl = pathToFileURL(
  path.resolve(__dirname, '../../lib/whatsapp/recipients.ts')
).href;

test('normalizeWhatsAppRecipient handles international numbers, local numbers with country code, and JIDs', async () => {
  const { normalizeWhatsAppRecipient } = await import(moduleUrl);

  assert.equal(normalizeWhatsAppRecipient('+91 98765 43210'), '919876543210');
  assert.equal(normalizeWhatsAppRecipient('0091-98765-43210'), '919876543210');
  assert.equal(normalizeWhatsAppRecipient('9876543210', '+91'), '919876543210');
  assert.equal(normalizeWhatsAppRecipient('09876543210', '91'), '919876543210');
  assert.equal(normalizeWhatsAppRecipient('+1 (415) 555-0199', '91'), '14155550199');
  assert.equal(normalizeWhatsAppRecipient('120363012345678901@g.us'), '120363012345678901@g.us');
  assert.equal(normalizeWhatsAppRecipient('not-a-number', '91'), null);
  assert.equal(normalizeWhatsAppRecipient('12345'), null);
});

test('parseBulkRecipients parses multi-line, CSV with names, deduplicates, and flags invalid entries', async () => {
  const { parseBulkRecipients } = await import(moduleUrl);

  const raw = [
    'Name,Phone',
    'Alice, +91 98765 43210',
    'Bob, 9123456789',
    '9876543210',
    '+91 99887 76655, Charlie',
    'bad-entry',
    '120363012345678901@g.us',
  ].join('\n');

  const result = parseBulkRecipients(raw, '91');

  assert.equal(result.valid.length, 4);
  assert.deepEqual(
    result.valid.map((r) => ({ normalized: r.normalized, name: r.name, isGroup: r.isGroup })),
    [
      { normalized: '919876543210', name: 'Alice', isGroup: false },
      { normalized: '919123456789', name: 'Bob', isGroup: false },
      { normalized: '919988776655', name: 'Charlie', isGroup: false },
      { normalized: '120363012345678901@g.us', name: undefined, isGroup: true },
    ]
  );
  assert.deepEqual(result.duplicates, ['9876543210']);
  assert.deepEqual(result.invalid, ['bad-entry']);
});

test('formatWhatsAppMessage interpolates {name} and {{name}} cleanly', async () => {
  const { formatWhatsAppMessage } = await import(moduleUrl);

  assert.equal(
    formatWhatsAppMessage('Hi {name}, check out our new video!', { name: 'Aarav', normalized: '919876543210' }),
    'Hi Aarav, check out our new video!'
  );
  assert.equal(
    formatWhatsAppMessage('Hello {{NAME}}!', { normalized: '919876543210' }),
    'Hello!'
  );
});
