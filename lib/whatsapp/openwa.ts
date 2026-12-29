import { createHash, randomUUID } from "node:crypto";

export interface OpenWaSession {
  id: string;
  name: string;
  status: string;
  phone?: string;
  pushName?: string;
}

export class OpenWaError extends Error {
  readonly status: number;

  constructor(message: string, status = 502) {
    super(message);
    this.status = status;
  }
}

function gatewayConfig() {
  const url = URL.parse(process.env.OPENWA_API_URL?.trim() || "");
  const key = process.env.OPENWA_API_KEY?.trim();
  if (!url || !key || url.username || url.password || url.search || url.hash ||
      !["/", "/api", "/api/"].includes(url.pathname) ||
      (url.protocol !== "https:" && url.origin !== "http://openwa:2785")) return null;
  return { origin: url.origin, key };
}

export function isOpenWaConfigured() {
  return gatewayConfig() !== null;
}

async function gateway<T>(path: string, method = "GET", body?: object): Promise<T> {
  const config = gatewayConfig();
  if (!config) throw new OpenWaError("Hosted WhatsApp has not been configured.", 503);
  let response: Response;
  try {
    response = await fetch(config.origin + "/api/sessions" + path, {
      method, redirect: "error", cache: "no-store",
      headers: { "X-Api-Key": config.key, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new OpenWaError("Hosted WhatsApp is unavailable. Try again shortly.", 503);
  }
  if (!response.ok) {
    if (response.status === 404) throw new OpenWaError("WhatsApp device or code is unavailable.", 404);
    if (response.status === 409) throw new OpenWaError("The device is changing state or this name is in use.", 409);
    if (response.status === 429) throw new OpenWaError("WhatsApp is busy. Try again shortly.", 429);
    throw new OpenWaError("Hosted WhatsApp could not complete the request.");
  }
  const result = await response.text();
  if (!result) return undefined as T;
  try { return JSON.parse(result) as T; }
  catch { throw new OpenWaError("Hosted WhatsApp returned an invalid response."); }
}

function prefix(owner: string) {
  return "ss-" + createHash("sha256").update(owner).digest("hex").slice(0, 20) + "-";
}

function deviceForUser(session: OpenWaSession, owner: string): OpenWaSession {
  return { id: session.id, name: session.name.slice(prefix(owner).length), status: session.status,
    phone: session.phone, pushName: session.pushName };
}

async function listDevices(owner: string) {
  const sessions = await gateway<OpenWaSession[]>("");
  if (!Array.isArray(sessions)) throw new OpenWaError("Hosted WhatsApp returned an invalid device list.");
  return sessions.filter((item) => typeof item?.name === "string" && item.name.startsWith(prefix(owner)))
    .map((item) => deviceForUser(item, owner));
}

async function ownedDevice(owner: string, id: string) {
  const device = (await listDevices(owner)).find((item) => item.id === id);
  if (!device) throw new OpenWaError("WhatsApp device not found.", 404);
  return device;
}

export async function getOpenWaStatus(owner: string) {
  const configured = isOpenWaConfigured();
  if (configured) {
    try {
      const sessions = await listDevices(owner);
      return { configured, online: true, sessions, activeSession: sessions.find((item) => item.status === "ready") ?? null };
    } catch { /* The status response reports provider downtime without leaking its address. */ }
  }
  return { configured, online: false, activeSession: null, sessions: [],
    error: configured ? "Hosted WhatsApp is temporarily unavailable." : "Hosted WhatsApp has not been configured." };
}

export async function createOpenWaSession(owner: string, label: string) {
  const name = label.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 26);
  if (!name) throw new OpenWaError("Enter a device name with at least one letter or number.", 400);
  const session = await gateway<OpenWaSession>("", "POST", { name: prefix(owner) + name });
  return deviceForUser(session, owner);
}

export async function controlOpenWaSession(owner: string, id: string, action: "start" | "stop" | "logout" | "delete") {
  await ownedDevice(owner, id);
  const path = "/" + encodeURIComponent(id);
  if (action === "delete") return gateway(path, "DELETE");
  return gateway(path + "/" + action, "POST");
}

export async function getOpenWaSessionQR(owner: string, id: string) {
  await ownedDevice(owner, id);
  const { qrCode } = await gateway<{ qrCode?: string }>("/" + encodeURIComponent(id) + "/qr");
  if (!qrCode || !/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(qrCode)) {
    throw new OpenWaError("The QR code is not ready yet.", 409);
  }
  return { qrCode };
}

export async function requestOpenWaPairingCode(owner: string, id: string, phoneNumber: string) {
  const device = await ownedDevice(owner, id);
  if (!["qr_ready", "qr"].includes(device.status)) throw new OpenWaError("Wait for the device to be ready to link.", 409);
  const { pairingCode } = await gateway<{ pairingCode: string }>("/" + encodeURIComponent(id) + "/pairing-code", "POST", { phoneNumber });
  return { pairingCode };
}

export interface OpenWaMediaAttachment {
  url: string;
  mediaType: "image" | "video";
  mimeType?: string;
  filename?: string;
}

interface Transmission {
  id: string;
  userId: string;
  recipient: string;
  messagePreview: string;
  status: "sent" | "failed";
  timestamp: string;
}

const recent: Transmission[] = [];

export function getTransmissionLogs(userId: string) {
  return recent.filter((item) => item.userId === userId).slice(0, 50).map(({ id, recipient, messagePreview, status, timestamp }) =>
    ({ id, recipient, messagePreview, status, timestamp }));
}

export async function sendOpenWaMessage({ phoneNumber, message = "", sessionId, mediaItems = [], userId }: {
  phoneNumber: string;
  message?: string;
  sessionId?: string;
  mediaItems?: OpenWaMediaAttachment[];
  userId: string;
}) {
  const device = sessionId ? await ownedDevice(userId, sessionId)
    : (await listDevices(userId)).find((item) => item.status === "ready");
  if (!device || device.status !== "ready") throw new OpenWaError("Link a WhatsApp device before sending.", 409);
  const chatId = phoneNumber.includes("@") ? phoneNumber : phoneNumber.replace(/\D/g, "") + "@c.us";
  const text = message.trim();
  const caption = text.length <= 1024 ? text : "";
  const path = "/" + encodeURIComponent(device.id) + "/messages/send-";
  const ids: string[] = [];
  let accepted = 0;
  const send = async (kind: "text" | "image" | "video", body: object) => {
    const result = await gateway<{ messageId?: string }>(path + kind, "POST", { chatId, ...body });
    accepted++;
    if (result?.messageId) ids.push(result.messageId);
  };
  const log = (status: "sent" | "failed") => {
    recent.unshift({ id: randomUUID(), userId, recipient: phoneNumber, messagePreview: (text || "Media attachment").slice(0, 100),
      status, timestamp: new Date().toISOString() });
    if (recent.length > 100) recent.pop();
  };
  try {
    if (text && (!mediaItems.length || !caption)) await send("text", { text });
    for (const [index, item] of mediaItems.entries()) {
      await send(item.mediaType, { url: item.url, mimetype: item.mimeType, filename: item.filename,
        ...(index === 0 && caption ? { caption } : {}) });
    }
  } catch (error) {
    log("failed");
    if (accepted) throw new OpenWaError("WhatsApp accepted part of this message. Check the chat before sending again.");
    throw error;
  }
  log("sent");
  return { success: true, messageId: ids[0], messageIds: ids, recipient: phoneNumber,
    notice: "Message accepted by WhatsApp.", session: device };
}
