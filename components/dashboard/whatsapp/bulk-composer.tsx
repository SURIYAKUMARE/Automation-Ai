"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock3,
  FileSpreadsheet,
  Film,
  FolderOpen,
  ImageIcon,
  LoaderCircle,
  Pause,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Users,
  X,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import {
  formatRecipientDisplay,
  formatWhatsAppMessage,
  parseBulkRecipients,
  sanitizeCountryCode,
  type ParsedWhatsAppRecipient,
} from "@/lib/whatsapp/recipients";
import {
  formatFileSize,
  MAX_WHATSAPP_ATTACHMENTS,
  uploadWhatsAppMediaFile,
  WHATSAPP_MEDIA_ACCEPT,
  type AttachedWhatsAppMedia,
} from "./media-uploader";
import { MediaLibraryPicker } from "./media-library-picker";

const fieldClass =
  "w-full rounded-xl border border-border bg-background px-3.5 py-2.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary";
const secondaryBtn =
  "inline-flex items-center justify-center gap-1.5 rounded-xl border border-border px-3 py-2 text-xs font-medium transition hover:bg-muted disabled:opacity-50";
const primaryBtn =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground transition hover:brightness-110 disabled:opacity-50";

type QueueItemStatus = "pending" | "sending" | "sent" | "failed" | "cancelled";

interface QueueItem {
  id: string;
  recipient: ParsedWhatsAppRecipient;
  status: QueueItemStatus;
  error?: string;
}

interface BulkComposerProps {
  deviceId?: string;
  deviceReady: boolean;
  onSent: () => Promise<void> | void;
}

const DELAY_OPTIONS = [
  { label: "1 sec (Fast)", value: 1000 },
  { label: "2 sec (Recommended)", value: 2000 },
  { label: "3 sec (Safe)", value: 3000 },
  { label: "5 sec (Cautious)", value: 5000 },
  { label: "10 sec (Slow)", value: 10000 },
];

export function BulkComposer({ deviceId, deviceReady, onSent }: BulkComposerProps) {
  const searchParams = useSearchParams();
  const [rawRecipients, setRawRecipients] = useState("");
  const [countryCode, setCountryCode] = useState("");
  const [message, setMessage] = useState("");
  const [attachments, setAttachments] = useState<AttachedWhatsAppMedia[]>([]);
  const [uploadingLabel, setUploadingLabel] = useState("");
  const [uploadPercent, setUploadPercent] = useState(0);
  const [dragActive, setDragActive] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [showPreviewList, setShowPreviewList] = useState(false);
  const [showInvalidList, setShowInvalidList] = useState(false);
  const [delayMs, setDelayMs] = useState(2000);

  // Active campaign state
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [running, setRunning] = useState(false);
  const [paused, setPaused] = useState(false);
  const [waitingNext, setWaitingNext] = useState(false);
  const pausedRef = useRef(false);
  const stoppedRef = useRef(false);
  const mountedRef = useRef(true);
  const preloadedMediaRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;
    try {
      const savedCc = window.localStorage.getItem("socialsync_wa_cc");
      if (savedCc) setCountryCode(sanitizeCountryCode(savedCc));
    } catch {
      // Ignore storage errors
    }
    return () => {
      mountedRef.current = false;
      stoppedRef.current = true;
    };
  }, []);

  // Pre-load media IDs when navigated from Media Library (?media=id1,id2)
  useEffect(() => {
    if (preloadedMediaRef.current) return;
    const mediaParam = searchParams.get("media");
    if (!mediaParam) return;
    preloadedMediaRef.current = true;

    const ids = mediaParam
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, MAX_WHATSAPP_ATTACHMENTS);
    if (!ids.length) return;

    void (async () => {
      const loaded: AttachedWhatsAppMedia[] = [];
      for (const id of ids) {
        try {
          const res = await fetch("/api/media/" + encodeURIComponent(id));
          if (!res.ok) continue;
          const data = await res.json();
          if (data?.media?.id) {
            const mime = String(data.media.mime_type || "");
            loaded.push({
              id: data.media.id,
              fileName: data.media.file_name || "Attachment",
              mimeType: mime,
              mediaType: mime.startsWith("video/") ? "video" : "image",
              fileSize: 0,
              previewUrl: data.previewUrl ?? null,
            });
          }
        } catch {
          // Skip unavailable asset
        }
      }
      if (mountedRef.current && loaded.length) {
        setAttachments((prev) => {
          const existing = new Set(prev.map((a) => a.id));
          return [...prev, ...loaded.filter((a) => !existing.has(a.id))].slice(0, MAX_WHATSAPP_ATTACHMENTS);
        });
        toast.success(`Loaded ${loaded.length} ${loaded.length === 1 ? "attachment" : "attachments"} from Media Library.`);
      }
    })();
  }, [searchParams]);

  const parsed = useMemo(
    () => parseBulkRecipients(rawRecipients, countryCode),
    [rawRecipients, countryCode]
  );

  const hasNames = useMemo(() => parsed.valid.some((r) => Boolean(r.name)), [parsed.valid]);
  const photoCount = attachments.filter((a) => a.mediaType === "image").length;
  const videoCount = attachments.filter((a) => a.mediaType === "video").length;

  function updateCountryCode(value: string) {
    const clean = sanitizeCountryCode(value);
    setCountryCode(clean);
    try {
      window.localStorage.setItem("socialsync_wa_cc", clean);
    } catch {
      // Ignore storage errors
    }
  }

  async function handleCsvImport(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      toast.error("Contact file must be under 2 MB.");
      return;
    }
    try {
      const content = await file.text();
      const imported = parseBulkRecipients(content, countryCode);
      if (!imported.valid.length) {
        toast.error("No valid phone numbers found in that file. Try setting a default country code.");
        return;
      }
      setRawRecipients((prev) => (prev.trim() ? `${prev.trim()}\n${content.trim()}` : content.trim()));
      toast.success(
        `Loaded ${imported.valid.length} ${imported.valid.length === 1 ? "number" : "numbers"} from ${file.name}.`
      );
    } catch {
      toast.error("Could not read contact file.");
    }
  }

  function cleanInvalidEntries() {
    if (!parsed.valid.length) {
      setRawRecipients("");
      return;
    }
    const cleaned = parsed.valid
      .map((item) => (item.name ? `${item.name}, ${formatRecipientDisplay(item.normalized)}` : formatRecipientDisplay(item.normalized)))
      .join("\n");
    setRawRecipients(cleaned);
    setShowInvalidList(false);
    toast.success("Kept only valid, deduplicated recipients.");
  }

  function removeRecipient(normalizedToRemove: string) {
    const remaining = parsed.valid
      .filter((item) => item.normalized !== normalizedToRemove)
      .map((item) => (item.name ? `${item.name}, ${formatRecipientDisplay(item.normalized)}` : formatRecipientDisplay(item.normalized)))
      .join("\n");
    setRawRecipients(remaining);
  }

  const handleFilesSelected = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      const availableSlots = MAX_WHATSAPP_ATTACHMENTS - attachments.length;
      if (availableSlots <= 0) {
        toast.info(`You can attach up to ${MAX_WHATSAPP_ATTACHMENTS} photos or videos per message.`);
        return;
      }

      const batch = files.slice(0, availableSlots);
      if (files.length > availableSlots) {
        toast.info(`Only the first ${availableSlots} file(s) were added (max ${MAX_WHATSAPP_ATTACHMENTS}).`);
      }

      for (const file of batch) {
        setUploadingLabel(file.name);
        setUploadPercent(5);
        try {
          const uploaded = await uploadWhatsAppMediaFile(file, (pct) => {
            if (mountedRef.current) setUploadPercent(pct);
          });
          if (!mountedRef.current) return;
          setAttachments((prev) => {
            if (prev.some((a) => a.id === uploaded.id)) return prev;
            return [...prev, uploaded].slice(0, MAX_WHATSAPP_ATTACHMENTS);
          });
          toast.success(`${uploaded.mediaType === "video" ? "Video" : "Photo"} attached: ${uploaded.fileName}`);
        } catch (err) {
          toast.error(`${file.name}: ${err instanceof Error ? err.message : "Upload failed"}`);
        }
      }

      if (mountedRef.current) {
        setUploadingLabel("");
        setUploadPercent(0);
      }
    },
    [attachments.length]
  );

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (running || Boolean(uploadingLabel)) return;
    const files = Array.from(event.dataTransfer.files ?? []);
    void handleFilesSelected(files);
  }

  async function sleepWithControl(ms: number) {
    const step = 150;
    let elapsed = 0;
    while (elapsed < ms) {
      if (stoppedRef.current) return;
      if (!pausedRef.current) {
        elapsed += step;
      }
      await new Promise((resolve) => window.setTimeout(resolve, step));
    }
  }

  async function waitWhilePaused() {
    while (pausedRef.current && !stoppedRef.current) {
      await new Promise((resolve) => window.setTimeout(resolve, 150));
    }
  }

  async function runDelivery(targets: QueueItem[]) {
    if (!targets.length) return;
    if (!deviceReady) {
      toast.error("Link and connect an OpenWA WhatsApp device before sending.");
      return;
    }

    const mediaAssetIds = attachments.map((a) => a.id);
    const trimmedMessage = message.trim();
    if (!trimmedMessage && !mediaAssetIds.length) {
      toast.error("Write a message or attach at least one photo or video.");
      return;
    }

    stoppedRef.current = false;
    pausedRef.current = false;
    setPaused(false);
    setRunning(true);
    setQueue(targets);

    let sentCount = 0;
    let failCount = 0;

    for (let index = 0; index < targets.length; index++) {
      await waitWhilePaused();
      if (stoppedRef.current) {
        setQueue((prev) =>
          prev.map((item, idx) => (idx >= index && item.status === "pending" ? { ...item, status: "cancelled" } : item))
        );
        break;
      }

      const current = targets[index];
      setQueue((prev) =>
        prev.map((item) => (item.id === current.id ? { ...item, status: "sending", error: undefined } : item))
      );

      const personalized = formatWhatsAppMessage(trimmedMessage, current.recipient);

      try {
        const res = await fetch("/api/whatsapp/send", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({
            sessionId: deviceId,
            phoneNumber: current.recipient.normalized,
            message: personalized,
            mediaAssetIds,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
          throw new Error(data?.error || "OpenWA could not deliver this message.");
        }
        sentCount++;
        if (mountedRef.current) {
          setQueue((prev) =>
            prev.map((item) => (item.id === current.id ? { ...item, status: "sent", error: undefined } : item))
          );
        }
      } catch (err) {
        failCount++;
        const reason = err instanceof Error ? err.message : "Delivery failed.";
        if (mountedRef.current) {
          setQueue((prev) =>
            prev.map((item) => (item.id === current.id ? { ...item, status: "failed", error: reason } : item))
          );
        }
      }

      void onSent();

      if (index < targets.length - 1 && !stoppedRef.current) {
        if (mountedRef.current) setWaitingNext(true);
        await sleepWithControl(delayMs);
        if (mountedRef.current) setWaitingNext(false);
      }
    }

    if (mountedRef.current) {
      setRunning(false);
      setPaused(false);
      setWaitingNext(false);
      if (stoppedRef.current) {
        toast.info(`Stopped: ${sentCount} sent, ${failCount} failed.`);
      } else if (failCount === 0) {
        toast.success(
          sentCount === 1
            ? "Message accepted by WhatsApp via OpenWA."
            : `All ${sentCount} messages accepted by WhatsApp via OpenWA.`
        );
      } else {
        toast.warning(`Completed: ${sentCount} sent, ${failCount} failed.`);
      }
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!parsed.valid.length) {
      toast.error("Add at least one valid phone number with country code.");
      return;
    }
    const items: QueueItem[] = parsed.valid.map((recipient, idx) => ({
      id: `${recipient.normalized}-${idx}-${Date.now()}`,
      recipient,
      status: "pending",
    }));
    void runDelivery(items);
  }

  function handleRetryFailed() {
    const failedItems = queue
      .filter((item) => item.status === "failed" || item.status === "cancelled")
      .map((item) => ({ ...item, status: "pending" as const, error: undefined }));
    if (!failedItems.length) return;
    void runDelivery(failedItems);
  }

  function togglePause() {
    pausedRef.current = !pausedRef.current;
    setPaused(pausedRef.current);
  }

  function stopCampaign() {
    stoppedRef.current = true;
    pausedRef.current = false;
    setPaused(false);
  }

  const queueStats = useMemo(() => {
    const total = queue.length;
    const sent = queue.filter((q) => q.status === "sent").length;
    const failed = queue.filter((q) => q.status === "failed").length;
    const cancelled = queue.filter((q) => q.status === "cancelled").length;
    const done = sent + failed + cancelled;
    const percent = total ? Math.round((done / total) * 100) : 0;
    return { total, sent, failed, cancelled, done, percent };
  }, [queue]);

  const canSend =
    !running &&
    !uploadingLabel &&
    deviceReady &&
    parsed.valid.length > 0 &&
    (Boolean(message.trim()) || attachments.length > 0);

  return (
    <>
      <section className="saas-card p-5 sm:p-7">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-accent p-2.5 text-accent-foreground">
              <Send size={19} />
            </div>
            <div>
              <h2 className="text-xl font-semibold tracking-tight">Bulk &amp; media sender</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Send text, photos, and videos to one or many WhatsApp numbers through OpenWA.
              </p>
            </div>
          </div>
          {parsed.valid.length > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-accent px-3 py-1 text-xs font-semibold text-accent-foreground">
              <Users size={13} />
              {parsed.valid.length} {parsed.valid.length === 1 ? "recipient" : "recipients"}
            </span>
          )}
        </div>

        <form className="mt-5 space-y-5" onSubmit={handleSubmit}>
          {/* 1. Recipients (Bulk / Single + CSV import) */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="wa-bulk-recipients" className="text-sm font-medium">
                Phone numbers (single or bulk)
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>Default code</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    placeholder="+91"
                    maxLength={5}
                    value={countryCode ? `+${countryCode}` : ""}
                    onChange={(event) => updateCountryCode(event.target.value)}
                    disabled={running}
                    className="w-16 rounded-lg border border-border bg-background px-2 py-1 text-center font-mono text-xs outline-none focus-visible:ring-2 focus-visible:ring-primary"
                  />
                </label>
                <label
                  className={cn(
                    secondaryBtn,
                    "cursor-pointer",
                    running && "pointer-events-none opacity-50"
                  )}
                >
                  <FileSpreadsheet size={14} />
                  Import CSV / TXT
                  <input
                    type="file"
                    accept=".csv,.txt,text/csv,text/plain"
                    className="sr-only"
                    disabled={running}
                    onChange={handleCsvImport}
                  />
                </label>
                {rawRecipients.trim() && (
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => {
                      setRawRecipients("");
                      setShowPreviewList(false);
                      setShowInvalidList(false);
                    }}
                    className={cn(secondaryBtn, "text-muted-foreground")}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            <textarea
              id="wa-bulk-recipients"
              rows={4}
              disabled={running}
              value={rawRecipients}
              onChange={(event) => setRawRecipients(event.target.value)}
              placeholder={
                "Paste numbers one per line, comma-separated, or Name, Number:\n+91 98765 43210\nAarav, +91 91234 56789\n9988776655 (uses default country code)"
              }
              className={cn(fieldClass, "min-h-28 resize-y font-mono text-xs leading-relaxed")}
            />

            {/* Parsed counts bar */}
            {(parsed.valid.length > 0 || parsed.duplicates.length > 0 || parsed.invalid.length > 0) && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/40 px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2 size={13} />
                    {parsed.valid.length} valid
                  </span>
                  {parsed.duplicates.length > 0 && (
                    <span className="text-muted-foreground">
                      · {parsed.duplicates.length} duplicate{parsed.duplicates.length === 1 ? "" : "s"} skipped
                    </span>
                  )}
                  {parsed.invalid.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowInvalidList((v) => !v)}
                      className="inline-flex items-center gap-1 font-medium text-amber-700 hover:underline dark:text-amber-400"
                    >
                      <AlertTriangle size={13} />
                      {parsed.invalid.length} invalid
                    </button>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {parsed.invalid.length > 0 && (
                    <button
                      type="button"
                      disabled={running}
                      onClick={cleanInvalidEntries}
                      className="font-medium text-primary hover:underline disabled:opacity-50"
                    >
                      Clean invalid
                    </button>
                  )}
                  {parsed.valid.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowPreviewList((v) => !v)}
                      className="inline-flex items-center gap-1 font-medium text-muted-foreground hover:text-foreground"
                    >
                      {showPreviewList ? "Hide list" : "Preview list"}
                      {showPreviewList ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Invalid entries callout */}
            {showInvalidList && parsed.invalid.length > 0 && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs">
                <p className="font-medium text-amber-800 dark:text-amber-300">
                  Could not parse these entries (add a country code like +91 or remove them):
                </p>
                <p className="mt-1 break-all font-mono text-[11px] text-amber-900/80 dark:text-amber-200/80">
                  {parsed.invalid.slice(0, 20).join(" · ")}
                  {parsed.invalid.length > 20 ? ` · +${parsed.invalid.length - 20} more` : ""}
                </p>
              </div>
            )}

            {/* Parsed recipients chip preview */}
            {showPreviewList && parsed.valid.length > 0 && (
              <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded-xl border border-border bg-background/60 p-2.5">
                {parsed.valid.map((item) => (
                  <span
                    key={item.normalized}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1 text-xs"
                  >
                    {item.name && <span className="font-medium text-foreground">{item.name}</span>}
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {formatRecipientDisplay(item.normalized)}
                    </span>
                    {!running && (
                      <button
                        type="button"
                        aria-label={`Remove ${item.normalized}`}
                        onClick={() => removeRecipient(item.normalized)}
                        className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <X size={11} />
                      </button>
                    )}
                  </span>
                ))}
              </div>
            )}
          </div>

          {/* 2. Photos & Videos (OpenWA Media) */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">
                Photos &amp; videos{" "}
                <span className="font-normal text-muted-foreground">
                  ({attachments.length}/{MAX_WHATSAPP_ATTACHMENTS})
                </span>
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <label
                  className={cn(
                    secondaryBtn,
                    "cursor-pointer",
                    (running || Boolean(uploadingLabel) || attachments.length >= MAX_WHATSAPP_ATTACHMENTS) &&
                      "pointer-events-none opacity-50"
                  )}
                >
                  <Upload size={14} />
                  Upload photo / video
                  <input
                    type="file"
                    accept={WHATSAPP_MEDIA_ACCEPT}
                    multiple
                    disabled={running || Boolean(uploadingLabel) || attachments.length >= MAX_WHATSAPP_ATTACHMENTS}
                    className="sr-only"
                    onChange={(event) => {
                      const files = Array.from(event.target.files ?? []);
                      event.target.value = "";
                      void handleFilesSelected(files);
                    }}
                  />
                </label>
                <button
                  type="button"
                  disabled={running || Boolean(uploadingLabel) || attachments.length >= MAX_WHATSAPP_ATTACHMENTS}
                  onClick={() => setLibraryOpen(true)}
                  className={secondaryBtn}
                >
                  <FolderOpen size={14} />
                  From library
                </button>
              </div>
            </div>

            <div
              onDragOver={(event) => {
                event.preventDefault();
                if (!running && !uploadingLabel) setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={handleDrop}
              className={cn(
                "rounded-xl border border-dashed p-4 transition",
                dragActive
                  ? "border-primary bg-accent/50"
                  : "border-border bg-muted/25"
              )}
            >
              {uploadingLabel ? (
                <div className="space-y-2 py-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="flex items-center gap-2 truncate font-medium">
                      <LoaderCircle size={14} className="shrink-0 animate-spin text-primary" />
                      Uploading {uploadingLabel}
                    </span>
                    <span className="font-mono text-muted-foreground">{uploadPercent}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-primary transition-all duration-200"
                      style={{ width: `${uploadPercent}%` }}
                    />
                  </div>
                </div>
              ) : attachments.length === 0 ? (
                <p className="py-1 text-center text-xs text-muted-foreground">
                  Drag &amp; drop photos (JPEG, PNG, WebP up to 15 MB) or videos (MP4, MOV, WebM up to 150 MB) here.
                  Uploaded once and delivered to every recipient via OpenWA.
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                  {attachments.map((item) => (
                    <div
                      key={item.id}
                      className="group relative overflow-hidden rounded-xl border border-border bg-card"
                    >
                      <div className="relative aspect-video w-full bg-muted">
                        {item.previewUrl ? (
                          item.mediaType === "video" && !item.previewUrl.includes(".thumb.jpg") ? (
                            <video
                              src={item.previewUrl}
                              muted
                              playsInline
                              preload="metadata"
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={item.previewUrl}
                              alt={item.fileName}
                              className="h-full w-full object-cover"
                            />
                          )
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                            {item.mediaType === "video" ? <Film size={22} /> : <ImageIcon size={22} />}
                          </div>
                        )}
                        <span className="absolute left-1.5 top-1.5 inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-[10px] font-medium text-white">
                          {item.mediaType === "video" ? <Film size={10} /> : <ImageIcon size={10} />}
                          {item.mediaType === "video" ? "Video" : "Photo"}
                        </span>
                        {!running && (
                          <button
                            type="button"
                            aria-label={`Remove ${item.fileName}`}
                            onClick={() => setAttachments((prev) => prev.filter((a) => a.id !== item.id))}
                            className="absolute right-1.5 top-1.5 rounded-full bg-black/75 p-1 text-white transition hover:bg-destructive"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                      <div className="px-2 py-1.5">
                        <p className="truncate text-[11px] font-medium">{item.fileName}</p>
                        {item.fileSize > 0 && (
                          <p className="text-[10px] text-muted-foreground">{formatFileSize(item.fileSize)}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 3. Message / Caption */}
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="wa-message-body" className="text-sm font-medium">
                {attachments.length > 0 ? "Caption / message (optional)" : "Message"}
              </label>
              <div className="flex items-center gap-2">
                {hasNames && (
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => setMessage((prev) => (prev ? `${prev} {name}` : "Hi {name}, "))}
                    className="inline-flex items-center gap-1 rounded-lg border border-border bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-foreground hover:bg-muted disabled:opacity-50"
                  >
                    <Sparkles size={11} className="text-primary" />
                    Insert {"{name}"}
                  </button>
                )}
                <span className="font-mono text-[11px] text-muted-foreground">
                  {message.length}/4096
                </span>
              </div>
            </div>

            <textarea
              id="wa-message-body"
              disabled={running}
              className={cn(fieldClass, "min-h-28 resize-y")}
              placeholder={
                attachments.length > 0
                  ? "Add a caption for your photo or video (optional)..."
                  : "Write your WhatsApp message..."
              }
              maxLength={4096}
              value={message}
              onChange={(event) => setMessage(event.target.value)}
            />

            {attachments.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {message.trim().length > 1024
                  ? "Text over 1,024 characters is sent first, followed immediately by your media attachments."
                  : "Caption is attached to the first photo or video, and extra media items follow in order."}
              </p>
            )}
          </div>

          {/* 4. Bulk pacing + Action bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
            {parsed.valid.length > 1 ? (
              <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
                <Clock3 size={14} />
                <span>Delay between sends</span>
                <select
                  disabled={running}
                  value={delayMs}
                  onChange={(event) => setDelayMs(Number(event.target.value))}
                  className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {DELAY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <span className="text-xs text-muted-foreground">
                {!deviceReady
                  ? "Link and connect an OpenWA device to start sending."
                  : attachments.length > 0
                    ? `Ready with ${[
                        photoCount ? `${photoCount} ${photoCount === 1 ? "photo" : "photos"}` : "",
                        videoCount ? `${videoCount} ${videoCount === 1 ? "video" : "videos"}` : "",
                      ]
                        .filter(Boolean)
                        .join(" & ")}.`
                    : "Ready to send through OpenWA."}
              </span>
            )}

            <button type="submit" className={primaryBtn} disabled={!canSend}>
              {running ? (
                <>
                  <LoaderCircle size={16} className="animate-spin" />
                  Sending...
                </>
              ) : (
                <>
                  {parsed.valid.length > 1 ? `Send to ${parsed.valid.length} numbers` : "Send via OpenWA"}
                  <ArrowUpRight size={17} />
                </>
              )}
            </button>
          </div>
        </form>

        {/* 5. Live Bulk Delivery Queue */}
        {queue.length > 0 && (
          <div className="mt-6 space-y-3 border-t border-border pt-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold">
                  Delivery progress ({queueStats.done}/{queueStats.total})
                </h3>
                <p className="text-xs text-muted-foreground">
                  {queueStats.sent} sent · {queueStats.failed} failed
                  {waitingNext && running && !paused ? " · Waiting before next number..." : ""}
                  {paused ? " · Paused" : ""}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {running ? (
                  <>
                    <button type="button" onClick={togglePause} className={secondaryBtn}>
                      {paused ? <Play size={13} /> : <Pause size={13} />}
                      {paused ? "Resume" : "Pause"}
                    </button>
                    <button
                      type="button"
                      onClick={stopCampaign}
                      className={cn(secondaryBtn, "text-destructive")}
                    >
                      <Square size={12} />
                      Stop
                    </button>
                  </>
                ) : (
                  <>
                    {queueStats.failed + queueStats.cancelled > 0 && (
                      <button type="button" onClick={handleRetryFailed} className={secondaryBtn}>
                        <RotateCcw size={13} />
                        Retry failed ({queueStats.failed + queueStats.cancelled})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setQueue([])}
                      className={cn(secondaryBtn, "text-muted-foreground")}
                    >
                      Dismiss
                    </button>
                  </>
                )}
              </div>
            </div>

            <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-all duration-300"
                style={{ width: `${queueStats.percent}%` }}
              />
            </div>

            <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-xl border border-border bg-background/60 px-3">
              {queue.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-3 py-2.5 text-xs">
                  <div className="min-w-0">
                    <p className="truncate font-medium">
                      {item.recipient.name ? `${item.recipient.name} · ` : ""}
                      <span className="font-mono">{formatRecipientDisplay(item.recipient.normalized)}</span>
                    </p>
                    {item.error && (
                      <p className="mt-0.5 truncate text-[11px] text-destructive">{item.error}</p>
                    )}
                  </div>
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium capitalize",
                      item.status === "sent" && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
                      item.status === "failed" && "bg-destructive/15 text-destructive",
                      item.status === "sending" && "bg-primary/15 text-primary",
                      (item.status === "pending" || item.status === "cancelled") &&
                        "bg-muted text-muted-foreground"
                    )}
                  >
                    {item.status === "sending" && <LoaderCircle size={11} className="animate-spin" />}
                    {item.status === "sent" && <CheckCircle2 size={11} />}
                    {item.status === "failed" && <XCircle size={11} />}
                    {item.status}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <MediaLibraryPicker
        open={libraryOpen}
        onClose={() => setLibraryOpen(false)}
        existingIds={attachments.map((a) => a.id)}
        maxTotal={MAX_WHATSAPP_ATTACHMENTS}
        onSelect={(picked) => {
          setAttachments((prev) => {
            const existing = new Set(prev.map((a) => a.id));
            return [...prev, ...picked.filter((p) => !existing.has(p.id))].slice(0, MAX_WHATSAPP_ATTACHMENTS);
          });
          toast.success(`Attached ${picked.length} ${picked.length === 1 ? "item" : "items"} from Media Library.`);
        }}
      />
    </>
  );
}
