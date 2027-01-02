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
  if (process.env.OPENWA_SANDBOX === "socialsync-wa") return { origin: "sandbox", key: "" };
  const url = URL.parse(process.env.OPENWA_API_URL?.trim() || "");
  const key = process.env.OPENWA_API_KEY?.trim();
  const local = !process.env.VERCEL && process.env.OPENWA_LOCAL === "true" &&
    url?.origin === "http://127.0.0.1:2785";
  if (!url || !key || url.username || url.password || url.search || url.hash ||
      !["/", "/api", "/api/"].includes(url.pathname) ||
      (url.protocol !== "https:" && url.origin !== "http://openwa:2785" && !local)) return null;
  return { origin: url.origin, key };
}

export function isOpenWaConfigured() {
  return gatewayConfig() !== null;
}

async function gateway<T>(path: string, method = "GET", body?: object, timeoutMs = 25_000): Promise<T> {
  const config = gatewayConfig();
  if (!config) throw new OpenWaError("Hosted WhatsApp has not been configured.", 503);
  let response: Response;
  try {
    response = config.origin === "sandbox"
      ? await sandboxRequest(path, method, body, timeoutMs)
      : await fetch(config.origin + "/api/sessions" + path, {
      method, redirect: "error", cache: "no-store",
      headers: { "X-Api-Key": config.key, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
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

// Keep OpenWA and its master key inside the private sandbox. Only the fixed
// session endpoint can be reached. Payloads never become shell arguments.
async function sandboxRequest(path: string, method: string, body?: object, timeoutMs = 25_000) {
  const { Sandbox } = await import("@vercel/sandbox");
  const { Readable } = await import("node:stream");
  const box = await Sandbox.get({ name: "socialsync-wa", resume: true });
  const cwd = "/vercel/sandbox/wa";
  const probe = await box.runCommand("bash", ["-c", "exec 3<>/dev/tcp/127.0.0.1/2786"]);
  if (probe.exitCode !== 0) {
    await box.runCommand({cmd:"flock", args:["-n","/tmp/wa.lock","node","dist/main.js"], cwd, detached:true});
  }
  const script = `
    const {path,method,body,timeoutMs}=JSON.parse(require("fs").readFileSync(0,"utf8"));
    (async()=>{
      const base="http://127.0.0.1:2786/api/sessions";
      const headers={"X-Api-Key":process.env.API_MASTER_KEY,"Content-Type":"application/json"};
      for(let i=0;i<${probe.exitCode === 0 ? 0 : 50};i++){
        if(await fetch(base,{headers,method:"HEAD"}).catch(()=>null))break;
        await new Promise(r=>setTimeout(r,400));
      }
      const r=await fetch(base+path,{method,headers,redirect:"error",body:JSON.stringify(body),signal:AbortSignal.timeout(timeoutMs||25000)});
      process.stdout.write(JSON.stringify([r.status,await r.text()]));
    })();
  `;
  const result = await box.runCommand({cmd:"node",cwd,args:["--env-file=.env","-e",script],
    stdin:Readable.from([Buffer.from(JSON.stringify({path,method,body,timeoutMs}))])});
  if(result.exitCode !== 0) throw new Error("OpenWA request failed");
  const [status,data] = JSON.parse(await result.stdout());
  return new Response(data || null,{status});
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
  if (device.status !== "qr_ready" && device.status !== "qr") throw new OpenWaError("Wait for the device to be ready to link.", 409);
  const { pairingCode } = await gateway<{ pairingCode: string }>("/" + encodeURIComponent(id) + "/pairing-code", "POST", { phoneNumber });
  return { pairingCode };
}

export interface OpenWaMediaAttachment {
  url: string;
  mediaType: "image" | "video";
  mimeType?: string;
  filename?: string;
}

export interface OpenWaTransmissionLog {
  id: string;
  recipient: string;
  messagePreview: string;
  status: "sent" | "failed";
  timestamp: string;
  mediaCount: number;
  mediaTypes: ("image" | "video")[];
  error?: string;
}

interface Transmission extends OpenWaTransmissionLog {
  userId: string;
}

const recent: Transmission[] = [];

export function getTransmissionLogs(userId: string): OpenWaTransmissionLog[] {
  return recent
    .filter((item) => item.userId === userId)
    .slice(0, 100)
    .map(({ id, recipient, messagePreview, status, timestamp, mediaCount, mediaTypes, error }) => ({
      id,
      recipient,
      messagePreview,
      status,
      timestamp,
      mediaCount,
      mediaTypes,
      error,
    }));
}

function summarizeMedia(mediaItems: OpenWaMediaAttachment[]): string {
  const images = mediaItems.filter((m) => m.mediaType === "image").length;
  const videos = mediaItems.filter((m) => m.mediaType === "video").length;
  const parts: string[] = [];
  if (images) parts.push(`${images} ${images === 1 ? "photo" : "photos"}`);
  if (videos) parts.push(`${videos} ${videos === 1 ? "video" : "videos"}`);
  return parts.join(" & ");
}

function recordTransmission(entry: Omit<Transmission, "id" | "timestamp">) {
  recent.unshift({
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    ...entry,
  });
  if (recent.length > 500) recent.pop();
}

async function resolveReadyDevice(userId: string, sessionId?: string): Promise<OpenWaSession> {
  const device = sessionId
    ? await ownedDevice(userId, sessionId)
    : (await listDevices(userId)).find((item) => item.status === "ready");
  if (!device || device.status !== "ready") {
    throw new OpenWaError("Link a WhatsApp device before sending.", 409);
  }
  return device;
}

async function dispatchToDevice({
  device,
  phoneNumber,
  message = "",
  mediaItems = [],
  userId,
}: {
  device: OpenWaSession;
  phoneNumber: string;
  message?: string;
  mediaItems?: OpenWaMediaAttachment[];
  userId: string;
}) {
  const chatId = phoneNumber.includes("@") ? phoneNumber : phoneNumber.replace(/\D/g, "") + "@c.us";
  const text = message.trim();
  const caption = text.length <= 1024 ? text : "";
  const path = "/" + encodeURIComponent(device.id) + "/messages/send-";
  const ids: string[] = [];
  let accepted = 0;

  const send = async (kind: "text" | "image" | "video", body: object) => {
    const timeoutMs = kind === "text" ? 25_000 : 60_000;
    const result = await gateway<{ messageId?: string }>(path + kind, "POST", { chatId, ...body }, timeoutMs);
    accepted++;
    if (result?.messageId) ids.push(result.messageId);
  };

  const mediaSummary = summarizeMedia(mediaItems);
  const previewBase = text
    ? mediaSummary
      ? `[${mediaSummary}] ${text}`
      : text
    : mediaSummary || "Media attachment";
  const mediaTypes = Array.from(new Set(mediaItems.map((m) => m.mediaType)));

  try {
    if (text && (!mediaItems.length || !caption)) await send("text", { text });
    for (const [index, item] of mediaItems.entries()) {
      await send(item.mediaType, {
        url: item.url,
        mimetype: item.mimeType,
        filename: item.filename,
        ...(index === 0 && caption ? { caption } : {}),
      });
    }
  } catch (error) {
    const errMsg = error instanceof OpenWaError ? error.message : "Hosted WhatsApp could not complete the request.";
    recordTransmission({
      userId,
      recipient: phoneNumber,
      messagePreview: previewBase.slice(0, 120),
      status: "failed",
      mediaCount: mediaItems.length,
      mediaTypes,
      error: errMsg,
    });
    if (accepted) {
      throw new OpenWaError("WhatsApp accepted part of this message. Check the chat before sending again.");
    }
    throw error;
  }

  recordTransmission({
    userId,
    recipient: phoneNumber,
    messagePreview: previewBase.slice(0, 120),
    status: "sent",
    mediaCount: mediaItems.length,
    mediaTypes,
  });

  return {
    success: true,
    messageId: ids[0],
    messageIds: ids,
    recipient: phoneNumber,
    mediaCount: mediaItems.length,
    notice: "Message accepted by WhatsApp.",
    session: device,
  };
}

export async function sendOpenWaMessage({ phoneNumber, message = "", sessionId, mediaItems = [], userId }: {
  phoneNumber: string;
  message?: string;
  sessionId?: string;
  mediaItems?: OpenWaMediaAttachment[];
  userId: string;
}) {
  const device = await resolveReadyDevice(userId, sessionId);
  return dispatchToDevice({ device, phoneNumber, message, mediaItems, userId });
}

export interface OpenWaBulkRecipientResult {
  recipient: string;
  name?: string;
  status: "sent" | "failed";
  messageId?: string;
  error?: string;
}

export async function sendOpenWaBulkMessages({
  recipients,
  sessionId,
  mediaItems = [],
  userId,
  delayMs = 1500,
}: {
  recipients: Array<{ phoneNumber: string; name?: string; message: string }>;
  sessionId?: string;
  mediaItems?: OpenWaMediaAttachment[];
  userId: string;
  delayMs?: number;
}) {
  const device = await resolveReadyDevice(userId, sessionId);
  const clampedDelay = Math.max(250, Math.min(10_000, Math.round(delayMs)));
  const results: OpenWaBulkRecipientResult[] = [];
  let sent = 0;
  let failed = 0;

  for (let i = 0; i < recipients.length; i++) {
    const entry = recipients[i];
    try {
      const res = await dispatchToDevice({
        device,
        phoneNumber: entry.phoneNumber,
        message: entry.message,
        mediaItems,
        userId,
      });
      sent++;
      results.push({
        recipient: entry.phoneNumber,
        name: entry.name,
        status: "sent",
        messageId: res.messageId,
      });
    } catch (error) {
      failed++;
      results.push({
        recipient: entry.phoneNumber,
        name: entry.name,
        status: "failed",
        error: error instanceof OpenWaError ? error.message : "Failed to send message.",
      });
    }

    if (i < recipients.length - 1) {
      await new Promise((resolve) => setTimeout(resolve, clampedDelay));
    }
  }

  return {
    success: sent > 0 && failed === 0,
    total: recipients.length,
    sent,
    failed,
    mediaCount: mediaItems.length,
    session: device,
    results,
  };
}
