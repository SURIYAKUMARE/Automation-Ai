export interface ParsedWhatsAppRecipient {
  raw: string;
  normalized: string;
  name?: string;
  isGroup: boolean;
}

export interface BulkRecipientParseResult {
  valid: ParsedWhatsAppRecipient[];
  duplicates: string[];
  invalid: string[];
}

const PHONE_OR_JID_PATTERN = /^(?:[1-9]\d{7,14}(?:@c\.us)?|\d{8,25}@g\.us)$/;
const HEADER_WORDS = new Set([
  "phone",
  "phone number",
  "phonenumber",
  "mobile",
  "number",
  "whatsapp",
  "contact",
  "recipient",
  "name",
  "full name",
  "fullname",
]);

export function sanitizeCountryCode(code?: string): string {
  if (!code) return "";
  return code.replace(/\D/g, "").replace(/^0+/, "").slice(0, 4);
}

/**
 * Normalizes a single phone number or WhatsApp JID (`@c.us` or `@g.us`).
 * Returns null when the input cannot be turned into a valid WhatsApp recipient.
 */
export function normalizeWhatsAppRecipient(raw: string, defaultCountryCode?: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Preserve group JIDs and explicit @c.us JIDs
  if (trimmed.includes("@")) {
    const compact = trimmed.replace(/[\s()+-]/g, "").toLowerCase();
    return PHONE_OR_JID_PATTERN.test(compact) ? compact : null;
  }

  let digits = trimmed.replace(/[\s().-]+/g, "");
  const hadExplicitPlus = digits.startsWith("+");
  if (hadExplicitPlus) {
    digits = digits.slice(1);
  }
  if (digits.startsWith("00")) {
    digits = digits.slice(2);
  }
  digits = digits.replace(/\D/g, "");
  if (!digits) return null;

  const cc = sanitizeCountryCode(defaultCountryCode);

  // Strip a single trunk leading 0 (e.g. 09876543210 -> 9876543210) when applying a country code
  if (!hadExplicitPlus && cc) {
    if (digits.startsWith("0") && digits.length >= 9 && digits.length <= 12) {
      digits = cc + digits.slice(1);
    } else if (digits.length === 10 && !digits.startsWith(cc)) {
      digits = cc + digits;
    }
  }

  if (!PHONE_OR_JID_PATTERN.test(digits)) return null;
  return digits;
}

function splitCsvLine(line: string): string[] {
  const cols: string[] = [];
  let current = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if ((ch === "," || ch === ";" || ch === "\t") && !inQuotes) {
      cols.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cols.push(current.trim());
  return cols;
}

function isHeaderLine(cols: string[]): boolean {
  const nonEmpty = cols.map((c) => c.trim().toLowerCase()).filter(Boolean);
  if (!nonEmpty.length) return true;
  return nonEmpty.every((cell) => HEADER_WORDS.has(cell));
}

/**
 * Parses bulk recipient lists from pasted text or CSV/TXT files.
 * Supports:
 * - One number per line (`+91 98765 43210`)
 * - Comma / semicolon separated numbers (`9876543210, 9123456789`)
 * - Name + Phone pairs (`Alice, +91 98765 43210` or `+91 98765 43210, Alice`)
 * - WhatsApp Group JIDs (`120363012345678901@g.us`)
 */
export function parseBulkRecipients(rawText: string, defaultCountryCode?: string): BulkRecipientParseResult {
  const valid: ParsedWhatsAppRecipient[] = [];
  const duplicates: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();

  const lines = rawText.split(/\r?\n/);

  const addCandidate = (rawPhone: string, name?: string) => {
    const trimmed = rawPhone.trim();
    if (!trimmed) return;
    const normalized = normalizeWhatsAppRecipient(trimmed, defaultCountryCode);
    if (!normalized) {
      invalid.push(trimmed);
      return;
    }
    const dedupeKey = normalized.endsWith("@c.us") ? normalized.slice(0, -5) : normalized;
    if (seen.has(dedupeKey)) {
      duplicates.push(trimmed);
      return;
    }
    seen.add(dedupeKey);
    valid.push({
      raw: trimmed,
      normalized,
      name: name?.trim() || undefined,
      isGroup: normalized.endsWith("@g.us"),
    });
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const cols = splitCsvLine(line).filter((cell) => cell.length > 0);
    if (!cols.length || isHeaderLine(cols)) continue;

    if (cols.length === 1) {
      addCandidate(cols[0]);
      continue;
    }

    // If 2 columns and exactly one of them parses as a phone/JID, treat the other as the contact name
    if (cols.length === 2) {
      const firstPhone = normalizeWhatsAppRecipient(cols[0], defaultCountryCode);
      const secondPhone = normalizeWhatsAppRecipient(cols[1], defaultCountryCode);
      if (firstPhone && !secondPhone) {
        addCandidate(cols[0], cols[1]);
        continue;
      }
      if (!firstPhone && secondPhone) {
        addCandidate(cols[1], cols[0]);
        continue;
      }
    }

    // Otherwise check if every column is a number (e.g. "9876543210, 9123456789, 9988776655")
    // or a multi-column CSV row containing a phone column and a name column.
    const phoneIndices: number[] = [];
    for (let i = 0; i < cols.length; i++) {
      if (normalizeWhatsAppRecipient(cols[i], defaultCountryCode)) {
        phoneIndices.push(i);
      }
    }

    if (phoneIndices.length === 1 && cols.length <= 5) {
      const phoneIdx = phoneIndices[0];
      const nameCandidate = cols.find((c, idx) => idx !== phoneIdx && /[a-zA-Z]/.test(c));
      addCandidate(cols[phoneIdx], nameCandidate);
      continue;
    }

    for (const token of cols) {
      addCandidate(token);
    }
  }

  return { valid, duplicates, invalid };
}

export function formatWhatsAppMessage(
  template: string,
  recipient: { name?: string; normalized?: string }
): string {
  const trimmed = template.trim();
  if (!trimmed) return "";
  const contactName = recipient.name?.trim() || "";
  return trimmed
    .replace(/\{\{\s*name\s*\}\}|\{\s*name\s*\}/gi, contactName)
    .replace(/[ \t]{2,}/g, " ")
    .replace(/ ([,.!?])/g, "$1")
    .trim();
}

export function formatRecipientDisplay(normalized: string): string {
  if (normalized.endsWith("@g.us")) return normalized;
  const bare = normalized.replace(/@c\.us$/, "");
  return bare.startsWith("+") ? bare : `+${bare}`;
}
