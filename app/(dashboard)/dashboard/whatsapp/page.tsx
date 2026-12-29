"use client";

import { Suspense, useCallback, useEffect, useState, type FormEvent } from "react";
import {
  CircleAlert,
  Film,
  ImageIcon,
  Link2,
  LoaderCircle,
  MessageCircle,
  Plus,
  QrCode,
  Radio,
  RefreshCw,
  Server,
  Smartphone,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import type { OpenWaSession, OpenWaTransmissionLog } from "@/lib/whatsapp/openwa";
import { BulkComposer } from "@/components/dashboard/whatsapp/bulk-composer";

type Status = {
  configured: boolean;
  online: boolean;
  sessions: OpenWaSession[];
  activeSession: OpenWaSession | null;
  error?: string;
};
type Operation = "start" | "stop" | "logout" | "delete";

const fields =
  "w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary";
const secondary =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-border px-3 py-2 text-sm font-medium transition hover:bg-muted disabled:opacity-50";
const primary =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition hover:brightness-110 disabled:opacity-50";

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch("/api/whatsapp/" + path, { cache: "no-store", ...options });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "WhatsApp could not complete the request.");
  return result;
}

function post<T>(path: string, body: object) {
  return request<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export default function WhatsAppPage() {
  const [status, setStatus] = useState<Status>();
  const [loadError, setLoadError] = useState(false);
  const [logs, setLogs] = useState<OpenWaTransmissionLog[]>([]);
  const [name, setName] = useState("");
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [qr, setQr] = useState("");
  const [pairPhone, setPairPhone] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [confirmedAction, setConfirmedAction] = useState<"logout" | "delete">();

  const selectedDevice = status?.sessions.find((item) => item.id === selected) ?? status?.sessions[0];
  const deviceId = selectedDevice?.id;
  const path = deviceId ? "sessions/" + encodeURIComponent(deviceId) : "";

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      setStatus(await request<Status>("status", { signal }));
      setLoadError(false);
    } catch {
      if (!signal?.aborted) setLoadError(true);
    }
  }, []);

  const refreshLogs = useCallback(async () => {
    const result = await request<{ logs: OpenWaTransmissionLog[] }>("logs").catch(() => null);
    if (result) setLogs(result.logs);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    void refreshLogs();
    const timer = window.setInterval(() => void refresh(controller.signal), 5000);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [refresh, refreshLogs]);

  useEffect(() => {
    if (!path || selectedDevice?.status !== "qr_ready") return;
    const controller = new AbortController();
    const fetchQr = async () => {
      const data = await request<{ qrCode: string }>(path + "/qr", { signal: controller.signal }).catch(() => null);
      if (!controller.signal.aborted) setQr(data?.qrCode ?? "");
    };
    void fetchQr();
    const timer = window.setInterval(fetchQr, 4000);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [path, selectedDevice?.status]);

  function chooseDevice(id: string) {
    setSelected(id);
    setQr("");
    setPairCode("");
    setConfirmedAction(undefined);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "WhatsApp request failed.");
    } finally {
      setBusy(false);
    }
  }

  function addDevice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void run(async () => {
      const { session } = await post<{ session: OpenWaSession }>("sessions", { name });
      chooseDevice(session.id);
      setName("");
      try {
        await post("sessions/" + encodeURIComponent(session.id) + "/action", { action: "start" });
      } finally {
        await refresh();
      }
    });
  }

  function changeDevice(action: Operation) {
    void run(async () => {
      await post(path + "/action", { action });
      if (action === "delete") chooseDevice("");
      setConfirmedAction(undefined);
      setPairCode("");
      setQr("");
      await refresh();
    });
  }

  return (
    <div className="space-y-6">
      <header className="workspace-hero flex flex-col gap-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <div className="mb-6 flex items-center gap-3">
            <div className="flex size-12 items-center justify-center rounded-2xl bg-[#d8f66c] text-[#15231b]">
              <MessageCircle size={24} />
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-white/10 px-3 py-1 text-xs font-medium text-white/90">
              <Server size={12} className="text-[#d8f66c]" />
              Powered by OpenWA
            </span>
          </div>
          <h1 className="text-4xl font-semibold tracking-tight sm:text-5xl">WhatsApp Bulk &amp; Media</h1>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-white/70 sm:text-base">
            Connect your WhatsApp phone via OpenWA and send messages, photos, and videos to single or bulk phone numbers.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span
            role="status"
            className="inline-flex items-center gap-2 rounded-full border border-white/20 px-3.5 py-2 text-sm"
          >
            <Radio size={16} className={status?.online ? "text-[#d8f66c]" : "text-white/60"} />
            {loadError
              ? "Status unavailable"
              : !status
                ? "Checking OpenWA"
                : status.online
                  ? "OpenWA online"
                  : status.configured
                    ? "OpenWA offline"
                    : "OpenWA setup required"}
          </span>
          <button
            type="button"
            title="Refresh OpenWA status"
            aria-label="Refresh OpenWA status"
            onClick={() => {
              void refresh();
              void refreshLogs();
            }}
            className="rounded-full border border-white/20 p-2.5 hover:bg-white/10"
          >
            <RefreshCw size={16} />
          </button>
        </div>
      </header>

      {(status?.error || loadError) && (
        <div role="status" className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
          <p className="flex items-center gap-3 font-medium text-foreground">
            <CircleAlert size={18} className="shrink-0 text-amber-500" />
            {loadError ? "Could not check OpenWA. Refresh to try again." : status?.error}
          </p>
          {status && !status.configured && (
            <p className="mt-2 pl-7 text-xs leading-relaxed text-muted-foreground">
              Set <code className="rounded bg-muted px-1.5 py-0.5 font-mono">OPENWA_API_URL</code> and{" "}
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono">OPENWA_API_KEY</code> in your environment
              (or start the included <code className="rounded bg-muted px-1.5 py-0.5 font-mono">docker compose up -d --build</code>{" "}
              stack with the OpenWA service), then refresh.
            </p>
          )}
        </div>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-12">
        {/* Left: OpenWA Device / Session Manager */}
        <section className="saas-card p-5 sm:p-7 xl:col-span-5">
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-accent p-2.5 text-accent-foreground">
              <Smartphone size={19} />
            </div>
            <div>
              <h2 className="text-xl font-semibold tracking-tight">OpenWA devices</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Link a WhatsApp account by QR code or pairing code.
              </p>
            </div>
          </div>

          <form className="mt-5 flex flex-wrap gap-2" onSubmit={addDevice}>
            <input
              className={cn(fields, "min-w-40 flex-1")}
              aria-label="New device name"
              placeholder="Device name (e.g. Sales Phone)"
              maxLength={26}
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
            />
            <button className={primary} disabled={!status?.online || busy}>
              <Plus size={17} />
              Add device
            </button>
          </form>

          {status?.online && !selectedDevice && (
            <div className="mt-5 rounded-xl border border-dashed border-border p-5 text-sm text-muted-foreground">
              Add your first OpenWA device to scan a WhatsApp QR code or link with a pairing code.
            </div>
          )}

          {selectedDevice && (
            <div className="mt-5 space-y-4 border-t border-border pt-5">
              <label className="block space-y-1.5 text-sm font-medium">
                Active sending device
                <select
                  className={fields}
                  value={deviceId}
                  onChange={(event) => chooseDevice(event.target.value)}
                >
                  {status?.sessions.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.pushName || item.name} ({item.status === "ready" ? "Ready" : item.status.replaceAll("_", " ")})
                    </option>
                  ))}
                </select>
              </label>

              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <span
                  className={cn(
                    "size-2 rounded-full",
                    selectedDevice.status === "ready" ? "bg-emerald-500" : "bg-amber-500"
                  )}
                />
                {selectedDevice.status === "ready"
                  ? "Ready to send via OpenWA"
                  : selectedDevice.status.replaceAll("_", " ")}
                {selectedDevice.phone && " · +" + selectedDevice.phone.replace(/^\+/, "")}
              </p>

              {selectedDevice.status === "qr_ready" && (
                <div className="space-y-4 rounded-xl bg-muted p-4">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <QrCode size={17} />
                    Link this device
                  </div>
                  {qr ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={qr}
                      width={176}
                      height={176}
                      alt="Scan this QR code using WhatsApp Linked devices"
                      className="mx-auto rounded-xl bg-white p-2"
                    />
                  ) : (
                    <p className="flex items-center justify-center gap-2 py-8 text-sm text-muted-foreground">
                      <LoaderCircle size={16} className="animate-spin" />
                      Waiting for QR code
                    </p>
                  )}
                  <p className="text-sm text-muted-foreground">
                    On your phone, open WhatsApp, select <strong>Linked devices</strong>, then{" "}
                    <strong>Link a device</strong>.
                  </p>
                  <form
                    className="flex flex-wrap gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void run(async () =>
                        setPairCode(
                          (await post<{ pairingCode: string }>(path + "/pairing-code", { phoneNumber: pairPhone }))
                            .pairingCode
                        )
                      );
                    }}
                  >
                    <input
                      type="tel"
                      className={cn(fields, "min-w-40 flex-1")}
                      aria-label="Phone number for pairing"
                      placeholder="Phone with country code"
                      value={pairPhone}
                      onChange={(event) => setPairPhone(event.target.value)}
                      required
                    />
                    <button className={secondary} disabled={busy}>
                      <Link2 size={16} />
                      Get code
                    </button>
                  </form>
                  {pairCode && (
                    <output className="block rounded-xl bg-card p-3 text-center font-mono text-lg tracking-[.2em]">
                      {pairCode}
                    </output>
                  )}
                </div>
              )}

              {confirmedAction ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>
                    {confirmedAction === "delete"
                      ? "Remove this device from SocialSync?"
                      : "Unlink this WhatsApp account?"}
                  </span>
                  <button className={secondary} onClick={() => setConfirmedAction(undefined)}>
                    Cancel
                  </button>
                  <button className={secondary} disabled={busy} onClick={() => changeDevice(confirmedAction)}>
                    Confirm
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {["disconnected", "failed", "stopped", "idle", "created"].includes(selectedDevice.status) ? (
                    <button className={secondary} disabled={busy} onClick={() => changeDevice("start")}>
                      Start device
                    </button>
                  ) : (
                    <button className={secondary} disabled={busy} onClick={() => changeDevice("stop")}>
                      Pause device
                    </button>
                  )}
                  {selectedDevice.status === "ready" && (
                    <button className={secondary} disabled={busy} onClick={() => setConfirmedAction("logout")}>
                      Unlink
                    </button>
                  )}
                  <button
                    className={cn(secondary, "text-destructive")}
                    disabled={busy}
                    onClick={() => setConfirmedAction("delete")}
                  >
                    Remove
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* Right: Bulk & Media Composer */}
        <div className="xl:col-span-7">
          <Suspense
            fallback={
              <div className="saas-card flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
                <LoaderCircle size={16} className="animate-spin" />
                Loading composer...
              </div>
            }
          >
            <BulkComposer
              deviceId={deviceId}
              deviceReady={selectedDevice?.status === "ready"}
              onSent={refreshLogs}
            />
          </Suspense>
        </div>
      </div>

      {/* Recent Sends */}
      <section className="saas-card p-5 sm:p-7">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-xl font-semibold tracking-tight">Recent OpenWA sends</h2>
          {logs.length > 0 && (
            <span className="text-xs text-muted-foreground">Showing last {logs.length}</span>
          )}
        </div>
        {logs.length ? (
          <ul className="mt-3 divide-y divide-border">
            {logs.map((item) => (
              <li key={item.id} className="flex items-center justify-between gap-4 py-3 text-sm">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="font-mono text-xs font-semibold">{item.recipient}</p>
                    {item.mediaTypes?.includes("image") && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        <ImageIcon size={10} />
                        Photo
                      </span>
                    )}
                    {item.mediaTypes?.includes("video") && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                        <Film size={10} />
                        Video
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">{item.messagePreview}</p>
                  {item.error && <p className="mt-0.5 truncate text-[11px] text-destructive">{item.error}</p>}
                </div>
                <div className="shrink-0 text-right">
                  <p className={cn("text-xs font-medium capitalize", item.status === "failed" && "text-destructive")}>
                    {item.status}
                  </p>
                  <time className="text-xs text-muted-foreground" dateTime={item.timestamp}>
                    {new Date(item.timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                  </time>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">No recent messages.</p>
        )}
      </section>
    </div>
  );
}
