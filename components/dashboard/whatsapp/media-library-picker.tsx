"use client";

import { useEffect, useState } from "react";
import { Check, Film, ImageIcon, LoaderCircle, Search, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { formatFileSize, type AttachedWhatsAppMedia } from "./media-uploader";

interface LibraryItem {
  id: string;
  file_name: string;
  file_size: number;
  mime_type: string;
  duration_seconds: number | null;
  previewUrl: string | null;
}

interface MediaLibraryPickerProps {
  open: boolean;
  onClose: () => void;
  existingIds: string[];
  maxTotal: number;
  onSelect: (items: AttachedWhatsAppMedia[]) => void;
}

export function MediaLibraryPicker({
  open,
  onClose,
  existingIds,
  maxTotal,
  onSelect,
}: MediaLibraryPickerProps) {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [typeFilter, setTypeFilter] = useState<"" | "image" | "video">("");
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<Record<string, AttachedWhatsAppMedia>>({});

  useEffect(() => {
    if (!open) return;
    setPicked({});
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError("");

    const params = new URLSearchParams({ page: "0" });
    if (typeFilter) params.set("type", typeFilter);
    if (search.trim()) params.set("q", search.trim());

    fetch("/api/media/list?" + params.toString(), { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error("Could not load Media Library.");
        const data = await res.json();
        setItems(Array.isArray(data.media) ? data.media : []);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "Could not load Media Library.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [open, typeFilter, search]);

  if (!open) return null;

  const remainingSlots = Math.max(0, maxTotal - existingIds.length);
  const pickedList = Object.values(picked);

  function toggleItem(item: LibraryItem) {
    if (existingIds.includes(item.id)) return;
    setPicked((prev) => {
      if (prev[item.id]) {
        const next = { ...prev };
        delete next[item.id];
        return next;
      }
      if (Object.keys(prev).length >= remainingSlots) return prev;
      return {
        ...prev,
        [item.id]: {
          id: item.id,
          fileName: item.file_name,
          mimeType: item.mime_type,
          mediaType: item.mime_type.startsWith("video/") ? "video" : "image",
          fileSize: item.file_size,
          previewUrl: item.previewUrl,
        },
      };
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-label="Pick photos and videos from Media Library"
    >
      <div
        className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div>
            <h3 className="text-base font-semibold tracking-tight">Attach from Media Library</h3>
            <p className="text-xs text-muted-foreground">
              Choose up to {remainingSlots} more {remainingSlots === 1 ? "photo or video" : "photos or videos"}.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Media Library picker"
            className="rounded-lg p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-b border-border px-5 py-3">
          <div className="relative min-w-44 flex-1">
            <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <input
              type="text"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search files..."
              className="w-full rounded-xl border border-border bg-background py-2 pl-9 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary"
            />
          </div>
          <div className="flex items-center gap-1 rounded-xl border border-border bg-muted/40 p-1">
            {(
              [
                { value: "", label: "All" },
                { value: "image", label: "Photos" },
                { value: "video", label: "Videos" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.label}
                type="button"
                onClick={() => setTypeFilter(tab.value)}
                className={cn(
                  "rounded-lg px-3 py-1.5 text-xs font-medium transition",
                  typeFilter === tab.value
                    ? "bg-card text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground"
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto p-5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
              <LoaderCircle size={18} className="animate-spin" />
              Loading your media...
            </div>
          ) : error ? (
            <p className="py-10 text-center text-sm text-destructive">{error}</p>
          ) : !items.length ? (
            <p className="py-10 text-center text-sm text-muted-foreground">
              No uploaded photos or videos match this filter yet.
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
              {items.map((item) => {
                const isVideo = item.mime_type.startsWith("video/");
                const alreadyAttached = existingIds.includes(item.id);
                const isPicked = Boolean(picked[item.id]);
                const disabled =
                  alreadyAttached || (!isPicked && pickedList.length >= remainingSlots);

                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={disabled}
                    onClick={() => toggleItem(item)}
                    className={cn(
                      "group relative overflow-hidden rounded-xl border text-left transition",
                      isPicked
                        ? "border-primary ring-2 ring-primary/40"
                        : alreadyAttached
                          ? "border-border opacity-55"
                          : "border-border hover:border-primary/60",
                      disabled && !alreadyAttached && "opacity-50"
                    )}
                  >
                    <div className="relative aspect-square w-full bg-muted">
                      {item.previewUrl ? (
                        isVideo && !item.previewUrl.includes(".thumb.jpg") ? (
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
                            alt={item.file_name}
                            className="h-full w-full object-cover"
                          />
                        )
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-muted-foreground">
                          {isVideo ? <Film size={24} /> : <ImageIcon size={24} />}
                        </div>
                      )}
                      <span className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-white">
                        {isVideo ? <Film size={11} /> : <ImageIcon size={11} />}
                        {isVideo ? "Video" : "Photo"}
                      </span>
                      {(isPicked || alreadyAttached) && (
                        <span className="absolute right-2 top-2 flex size-6 items-center justify-center rounded-full bg-primary text-primary-foreground shadow">
                          <Check size={14} />
                        </span>
                      )}
                    </div>
                    <div className="p-2">
                      <p className="truncate text-xs font-medium text-foreground">{item.file_name}</p>
                      <p className="text-[11px] text-muted-foreground">
                        {alreadyAttached ? "Already attached" : formatFileSize(item.file_size)}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border px-5 py-3.5">
          <span className="text-xs text-muted-foreground">
            {pickedList.length} selected
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-border px-3.5 py-2 text-xs font-medium hover:bg-muted"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!pickedList.length}
              onClick={() => {
                onSelect(pickedList);
                onClose();
              }}
              className="rounded-xl bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:brightness-110 disabled:opacity-50"
            >
              Attach {pickedList.length || ""} {pickedList.length === 1 ? "item" : "items"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
