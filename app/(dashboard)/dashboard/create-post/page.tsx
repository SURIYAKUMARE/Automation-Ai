"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  UploadCloud,
  Sparkles,
  Send,
  Calendar,
  X,
  Check,
  Save,
  Video,
  Image as ImageIcon,
  AtSign,
  UserPlus,
  Eye,
  Smile,
  Clock,
  ChevronRight,
  ChevronLeft,
  RotateCw,
  Share2,
  CheckCircle2,
  AlertCircle,
  FileVideo,
  FileImage,
  Plus,
  Layers,
  ArrowLeft,
  ArrowRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { prepareMediaPreview, prepareMultiImagePreviews } from "@/lib/ai/media-preview";
import { convertImageToVideo, convertImagesToSlideshowVideo, autoFormatImage, formatImageForInstagram } from "@/lib/media/image-to-video";
import { UploadPublishingSettings } from "@/components/dashboard/upload-publishing-settings";
import { SocialPlatform, SupportedTone } from "@/types";
import { PlatformIcon } from "@/components/platform-icon";
import { SocialMediaLivePreview } from "@/components/dashboard/social-media-live-preview";
import {
  ALL_RATHINAM_HASHTAGS,
  mergeHashtags,
  parseHashtagList,
  RATHINAM_DEFAULT_AUTO_TAGS,
  RATHINAM_HASHTAG_PACKS,
  RATHINAM_PROMPT_TEMPLATES,
  toggleHashtag,
} from "@/lib/branding/rathinam";
import Link from "next/link";
import { cn } from "@/lib/utils";

type ActivePlatform = SocialPlatform | "whatsapp";

interface PlatformOption {
  id: ActivePlatform;
  name: string;
  tag: string;
  maxChars: number;
}

const PLATFORMS: PlatformOption[] = [
  { id: "instagram", name: "Instagram", tag: "Photo or Video (Reel)", maxChars: 2200 },
  { id: "facebook", name: "Facebook", tag: "Photo, Video, or Text", maxChars: 63206 },
  { id: "linkedin", name: "LinkedIn", tag: "Photo, Video, or Text", maxChars: 3000 },
  { id: "youtube", name: "YouTube", tag: "Video Only (MP4/MOV)", maxChars: 5000 },
  { id: "whatsapp", name: "WhatsApp", tag: "Direct message", maxChars: 4096 },
];

const QUICK_EMOJIS = ["🔥", "🚀", "✨", "💡", "👏", "👇", "📈", "🎯", "🙌", "❤️", "🤝", "⚡"];

interface PlatformContent {
  title?: string;
  caption: string;
  generatedCaption?: boolean;
  hashtags: string;
  keywords?: string[];
  youtubePrivacy?: "private" | "unlisted" | "public";
  alt_text?: string;
  alternatives?: string[];
  rationale?: string;
}

type Destination = { id: string; platform: ActivePlatform; account_name: string; account_handle?: string; avatar_url?: string; status: string };

interface SelectedMediaEntry {
  key: string;
  file?: File;
  rawFile?: File;
  previewUrl: string;
  assetId?: string;
  isVideo: boolean;
  duration?: number;
  name: string;
}

export default function CreatePostPage() {
  const router = useRouter();

  // Mobile step switcher: 1 = Channels & Media, 2 = Content, 3 = Preview & Publish
  const [mobileStep, setMobileStep] = React.useState<1 | 2 | 3>(1);

  // Multi-media state (1 video OR 1-10 photos)
  const [mediaItems, setMediaItems] = React.useState<SelectedMediaEntry[]>([]);
  const [draftId, setDraftId] = React.useState<string>();

  const primaryMedia = mediaItems[0] || null;
  const selectedFile = primaryMedia?.file || null;
  const mediaPreview = primaryMedia?.previewUrl || null;
  const mediaUrls = React.useMemo(() => mediaItems.map((m) => m.previewUrl).filter(Boolean), [mediaItems]);
  const isVideo = Boolean(primaryMedia?.isVideo);
  const duration = primaryMedia?.duration;
  const savedAssetId = primaryMedia?.assetId;
  const createdBlobUrls = React.useRef<Set<string>>(new Set());
  const uploadedAssetsCache = React.useRef<Map<File, string>>(new Map());
  const inFlightUploadsRef = React.useRef<Map<File, Promise<string>>>(new Map());
  const uploadControllersRef = React.useRef<Map<File, AbortController>>(new Map());

  // Platform selection
  const [accounts, setAccounts] = React.useState<Destination[]>([]);
  const [accountIds, setAccountIds] = React.useState<string[]>([]);
  const [whatsappRecipient, setWhatsappRecipient] = React.useState("");
  const [brandOrgName, setBrandOrgName] = React.useState("");
  const connectedPlatforms = accounts.map((account) => account.platform);
  const [selectedPlatforms, setSelectedPlatforms] = React.useState<ActivePlatform[]>(["instagram"]);
  const destinationChosen = React.useRef(false);
  const [activeTab, setActiveTab] = React.useState<ActivePlatform>("instagram");

  // Fetch real connected accounts, profile & OpenWA WhatsApp session on load
  React.useEffect(() => {
    async function loadAccounts() {
      try {
        const [accRes, waRes, profRes] = await Promise.allSettled([
          fetch("/api/accounts"),
          fetch("/api/whatsapp/status"),
          fetch("/api/profile"),
        ]);

        if (profRes.status === "fulfilled" && profRes.value.ok) {
          const profData = await profRes.value.json();
          const org = profData?.profile?.organization?.trim() || profData?.profile?.full_name?.trim();
          if (org) setBrandOrgName(org);
        }

        let active: Destination[] = [];
        if (accRes.status === "fulfilled" && accRes.value.ok) {
          const data = await accRes.value.json();
          active = ((data.accounts || []) as Destination[]).filter((account) => account.status === "active");
        }

        if (waRes.status === "fulfilled" && waRes.value.ok) {
          const waData = await waRes.value.json();
          if (waData.online && waData.activeSession) {
            const sess = waData.activeSession;
            const phoneDisplay = sess.phone ? `+${sess.phone}` : "OpenWA";
            active.push({
              id: "whatsapp-" + (sess.id || "session-1"),
              platform: "whatsapp",
              account_name: `${sess.pushName || sess.name || "WhatsApp"} (${phoneDisplay})`,
              account_handle: sess.phone ? `+${sess.phone}` : "@openwa",
              avatar_url: "/platforms/whatsapp.png",
              status: "active",
            });
          }
        }

        setAccounts(active);
        if (new URLSearchParams(window.location.search).has("draft")) return;
        const defaultDestinations = active.filter((account) => account.platform !== "whatsapp");
        const autoSelected = defaultDestinations.length > 0 ? defaultDestinations : active;
        setAccountIds(autoSelected.map((account) => account.id));
        if (autoSelected.length > 0 && !destinationChosen.current) {
          const platforms = [...new Set(autoSelected.map((account) => account.platform))];
          setSelectedPlatforms(platforms);
          setActiveTab(platforms[0]);
        }
      } catch (e) {
        console.warn("Failed to fetch connected accounts:", e);
      }
    }
    loadAccounts();
  }, []);

  // Per-platform tailored content
  const [platformContents, setPlatformContents] = React.useState<Record<ActivePlatform, PlatformContent>>({
    instagram: { caption: "", hashtags: "" },
    facebook: { caption: "", hashtags: "" },
    linkedin: { caption: "", hashtags: "" },
    youtube: { title: "", caption: "", hashtags: "" },
    whatsapp: { caption: "", hashtags: "" },
  });

  // AI & Context Prompt
  const [topicPrompt, setTopicPrompt] = React.useState("");
  const [language, setLanguage] = React.useState<"English" | "Tamil" | "Tanglish">("English");
  const [tone, setTone] = React.useState<SupportedTone>("Professional");
  const [hashtagLimit, setHashtagLimit] = React.useState(12);
  const [summary, setSummary] = React.useState("");
  const [review, setReview] = React.useState(false);
  const [uploadProgress, setUploadProgress] = React.useState<number | null>(null);
  const [isGenerating, setIsGenerating] = React.useState(false);
  const [autoGenerate, setAutoGenerate] = React.useState(true);
  const [autoIncludeRathinamTags, setAutoIncludeRathinamTags] = React.useState(true);
  const [showAllRathinamChips, setShowAllRathinamChips] = React.useState(false);

  React.useEffect(() => {
    try {
      const saved = localStorage.getItem("socialsync_auto_rathinam_tags");
      if (saved === "true") setAutoIncludeRathinamTags(true);
      else if (saved === "false") setAutoIncludeRathinamTags(false);
    } catch {
      // ignore
    }
  }, []);

  const toggleAutoRathinamTags = (checked: boolean) => {
    setAutoIncludeRathinamTags(checked);
    try {
      localStorage.setItem("socialsync_auto_rathinam_tags", String(checked));
    } catch {
      // ignore
    }
  };

  // Scheduling
  const [isScheduled, setIsScheduled] = React.useState(false);
  const [weeklyOccurrences, setWeeklyOccurrences] = React.useState(1);
  const [scheduledDateTime, setScheduledDateTime] = React.useState("");

  // Submitting
  const [isPublishing, setIsPublishing] = React.useState(false);
  const [isConvertingVideo, setIsConvertingVideo] = React.useState(false);
  const [targetPhotoFormat, setTargetPhotoFormat] = React.useState<"jpeg" | "png">("jpeg");
  const [uploadPublishing, setUploadPublishing] = React.useState(false);
  const [publishNextUpload, setPublishNextUpload] = React.useState(false);
  const [autoUploadError, setAutoUploadError] = React.useState<string | null>(null);
  const [mentionInput, setMentionInput] = React.useState("");
  const [showMentionBar, setShowMentionBar] = React.useState(false);
  const uploadRequest = React.useRef<XMLHttpRequest | null>(null);
  const photoInputRef = React.useRef<HTMLInputElement | null>(null);
  const videoInputRef = React.useRef<HTMLInputElement | null>(null);
  const appendPhotosRef = React.useRef(false);

  const handleAddMention = (handle: string) => {
    const cleanHandle = handle.startsWith("@") ? handle.trim() : `@${handle.trim()}`;
    if (!cleanHandle || cleanHandle === "@") return;
    const currentCaption = currentContent.caption || "";
    const space = currentCaption.length > 0 && !currentCaption.endsWith(" ") && !currentCaption.endsWith("\n") ? " " : "";
    updateCurrentCaption(currentCaption + space + cleanHandle + " ");
    setMentionInput("");
  };

  const handleInsertEmoji = (emoji: string) => {
    const currentCaption = currentContent.caption || "";
    updateCurrentCaption(currentCaption + emoji);
  };

  // Draft, handoff & multi-media loading
  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("draft");
    const assetParam = params.get("media") || params.get("assetId");
    const controller = new AbortController();
    if (!id) {
      const validPlatforms: ActivePlatform[] = ["instagram", "facebook", "linkedin", "youtube", "whatsapp"];
      try {
        const rawHandoff = sessionStorage.getItem("socialsync_composer_handoff");
        if (rawHandoff) {
          sessionStorage.removeItem("socialsync_composer_handoff");
          const handoff = JSON.parse(rawHandoff) as {
            platform?: string;
            selectedPlatforms?: string[];
            topicPrompt?: string;
            title?: string;
            caption?: string;
            hashtags?: string;
            platforms?: Record<string, { title?: string; caption?: string; hashtags?: string[] | string; alt_text?: string }>;
          };
          if (handoff.topicPrompt) setTopicPrompt(handoff.topicPrompt);
          const handoffPlatforms = (handoff.selectedPlatforms || (handoff.platform ? [handoff.platform] : []))
            .filter((p): p is ActivePlatform => validPlatforms.includes(p as ActivePlatform));
          if (handoffPlatforms.length > 0) {
            destinationChosen.current = true;
            setSelectedPlatforms(handoffPlatforms);
            setActiveTab(handoffPlatforms[0]);
          }
          setPlatformContents((prev) => {
            const next = { ...prev };
            if (handoff.platforms) {
              for (const [key, variant] of Object.entries(handoff.platforms)) {
                if (!validPlatforms.includes(key as ActivePlatform) || !variant?.caption) continue;
                const p = key as ActivePlatform;
                const tags = Array.isArray(variant.hashtags) ? variant.hashtags.join(" ") : (variant.hashtags || "");
                next[p] = {
                  ...next[p],
                  title: variant.title || next[p].title,
                  caption: variant.caption,
                  hashtags: tags,
                  alt_text: variant.alt_text || next[p].alt_text,
                };
              }
            }
            if (handoff.caption) {
              const target = validPlatforms.includes(handoff.platform as ActivePlatform)
                ? (handoff.platform as ActivePlatform)
                : (handoffPlatforms[0] || "instagram");
              next[target] = {
                ...next[target],
                title: handoff.title || next[target].title,
                caption: handoff.caption,
                hashtags: handoff.hashtags ?? next[target].hashtags,
              };
            }
            return next;
          });
        }
      } catch {
        // Ignore malformed handoff payload
      }

      const qpPlatform = params.get("platform") as ActivePlatform | null;
      const qpPrompt = params.get("prompt");
      const qpTitle = params.get("title");
      const qpCaption = params.get("caption");
      const qpHashtags = params.get("hashtags");
      if (qpPrompt) setTopicPrompt((curr) => curr || qpPrompt);
      if (qpPlatform && validPlatforms.includes(qpPlatform)) {
        destinationChosen.current = true;
        setSelectedPlatforms((curr) => (curr.includes(qpPlatform) ? curr : [...curr, qpPlatform]));
        setActiveTab(qpPlatform);
      }
      if (qpTitle || qpCaption || qpHashtags) {
        const target = qpPlatform && validPlatforms.includes(qpPlatform) ? qpPlatform : "instagram";
        setPlatformContents((prev) => ({
          ...prev,
          [target]: {
            ...prev[target],
            title: qpTitle || prev[target].title,
            caption: qpCaption || prev[target].caption,
            hashtags: qpHashtags || prev[target].hashtags,
          },
        }));
      }

      if (!assetParam) return;
      const assetIds = assetParam.split(",").map((v) => v.trim()).filter(Boolean).slice(0, 10);
      Promise.all(
        assetIds.map(async (assetId) => {
          const response = await fetch("/api/media/" + encodeURIComponent(assetId), { signal: controller.signal });
          const data = await response.json();
          if (!response.ok) throw new Error("Media unavailable");
          return {
            key: data.media.id,
            assetId: data.media.id,
            previewUrl: data.previewUrl,
            isVideo: data.media.mime_type.startsWith("video/"),
            duration: data.media.duration_seconds ?? undefined,
            name: data.media.file_name || "Saved media",
          } satisfies SelectedMediaEntry;
        })
      )
        .then((loaded) => {
          if (controller.signal.aborted || !loaded.length) return;
          setMediaItems(loaded);
          if (!loaded[0].isVideo) {
            setSelectedPlatforms((prev) => prev.filter((p) => p !== "youtube"));
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) toast.error("Could not attach the saved media.");
        });
      return () => controller.abort();
    }
    fetch("/api/posts/" + encodeURIComponent(id), { signal: controller.signal }).then(async (response) => {
      const data = await response.json();
      if (!response.ok || data.post.status !== "draft") throw new Error("Draft unavailable");
      const post = data.post;
      setDraftId(post.id);
      setTopicPrompt(post.raw_prompt || post.title || "");
      setSelectedPlatforms(post.target_platforms);
      setAccountIds((post.post_targets ?? []).map((target: { social_account_id: string }) => target.social_account_id));
      setActiveTab(post.target_platforms[0] || "instagram");
      const loadedAssets: SelectedMediaEntry[] = Array.isArray(data.mediaAssets) && data.mediaAssets.length > 0
        ? data.mediaAssets.map((item: { id: string; url: string; mediaType?: string; durationSeconds?: number | null; fileName?: string | null }) => ({
            key: item.id,
            assetId: item.id,
            previewUrl: item.url,
            isVideo: item.mediaType === "video",
            duration: item.durationSeconds ?? undefined,
            name: item.fileName || "Attached media",
          }))
        : data.previewUrl
          ? [{
              key: post.media_asset_id || "draft-media",
              assetId: post.media_asset_id || undefined,
              previewUrl: data.previewUrl,
              isVideo: data.mediaType === "video",
              name: "Attached media",
            }]
          : [];
      setMediaItems(loadedAssets);
      setPlatformContents((current) => {
        const updated = { ...current };
        for (const variant of post.post_variants) {
          const platform = variant.platform as SocialPlatform;
          updated[platform] = { caption: variant.caption, title: variant.title, hashtags: (variant.hashtags || []).join(" "),
            keywords: variant.keywords, youtubePrivacy: variant.youtube_privacy ?? undefined, alt_text: variant.alt_text ?? undefined };
        }
        return updated;
      });
    }).catch(() => { if (!controller.signal.aborted) toast.error("Could not load the saved draft."); });
    return () => controller.abort();
  }, []);

  // Toggle platform selection
  const togglePlatform = (id: ActivePlatform) => {
    destinationChosen.current = true;
    if (id === "youtube" && !isVideo && mediaItems.length > 0) {
      toast.error("YouTube only accepts video files. Click 'Convert to 1080p MP4 Video' in Step 2 first!");
      return;
    }
    setSelectedPlatforms((prev) => {
      const willInclude = !prev.includes(id);
      const next = willInclude ? [...prev, id] : prev.filter((p) => p !== id);
      if (next.length > 0 && !next.includes(activeTab)) {
        setActiveTab(next[0]);
      }
      if (willInclude) {
        const platformAccs = accounts.filter((a) => a.platform === id).map((a) => a.id);
        if (platformAccs.length > 0) {
          setAccountIds((curr) => [...new Set([...curr, ...platformAccs])]);
        }
      }
      return next;
    });
  };

  React.useEffect(() => () => {
    createdBlobUrls.current.forEach((url) => URL.revokeObjectURL(url));
    createdBlobUrls.current.clear();
  }, []);

  const clearGeneratedCaptions = () => {
    setSummary("");
    setPlatformContents((previous) => {
      const updated = { ...previous };
      for (const platform of PLATFORMS) {
        const content = previous[platform.id];
        if (content.generatedCaption) {
          updated[platform.id] = { caption: "", hashtags: "", youtubePrivacy: content.youtubePrivacy };
        }
      }
      return updated;
    });
  };

  async function measureMediaFile(file: File): Promise<{ width?: number; height?: number; duration?: number }> {
    const isVidFile = file.type.startsWith("video/");
    const objectUrl = URL.createObjectURL(file);
    try {
      if (isVidFile) {
        return await new Promise((resolve) => {
          const timer = window.setTimeout(() => resolve({}), 2000);
          const v = document.createElement("video");
          v.preload = "metadata";
          v.onloadedmetadata = () => {
            window.clearTimeout(timer);
            resolve({
              width: v.videoWidth || undefined,
              height: v.videoHeight || undefined,
              duration: Number.isFinite(v.duration) ? Math.round(v.duration) : undefined,
            });
          };
          v.onerror = () => {
            window.clearTimeout(timer);
            resolve({});
          };
          v.src = objectUrl;
        });
      }
      return await new Promise((resolve) => {
        const timer = window.setTimeout(() => resolve({}), 2000);
        const img = new Image();
        img.onload = () => {
          window.clearTimeout(timer);
          resolve({ width: img.naturalWidth || undefined, height: img.naturalHeight || undefined });
        };
        img.onerror = () => {
          window.clearTimeout(timer);
          resolve({});
        };
        img.src = objectUrl;
      });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  const cancelFileUpload = (file?: File) => {
    if (!file) return;
    const controller = uploadControllersRef.current.get(file);
    if (controller) {
      controller.abort();
      uploadControllersRef.current.delete(file);
    }
    inFlightUploadsRef.current.delete(file);
  };

  async function storeFile(file: File, options?: { background?: boolean }) {
    const cachedId = uploadedAssetsCache.current.get(file);
    if (cachedId) return cachedId;
    const existingPromise = inFlightUploadsRef.current.get(file);
    if (existingPromise) return existingPromise;

    const isBackground = Boolean(options?.background);
    const controller = new AbortController();
    uploadControllersRef.current.set(file, controller);
    if (!isBackground) setUploadProgress(0);

    const task = (async (): Promise<string> => {
      try {
        const isVidFile = file.type.startsWith("video/");
        // Run local metadata inspection and signed-URL initialization concurrently
        const [dims, directInitRes] = await Promise.all([
          measureMediaFile(file),
          fetch("/api/media/direct-upload", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fileName: file.name, fileType: file.type || "application/octet-stream", fileSize: file.size }),
            signal: controller.signal,
          }).catch(() => null),
        ]);

        if (controller.signal.aborted) throw new Error("Upload cancelled");

        // 1. Direct Supabase Storage Upload
        try {
          if (directInitRes?.ok) {
            const directData = await directInitRes.json();
            if (directData.signedUrl && directData.path) {
              await new Promise<void>((resolve, reject) => {
                const xhr = new XMLHttpRequest();
                const onAbort = () => xhr.abort();
                controller.signal.addEventListener("abort", onAbort, { once: true });
                if (!isBackground) uploadRequest.current = xhr;
                xhr.open("PUT", directData.signedUrl);
                xhr.setRequestHeader("Content-Type", directData.fileType || file.type || "application/octet-stream");
                xhr.upload.onprogress = (event) => {
                  if (!isBackground && event.lengthComputable) setUploadProgress(Math.round((event.loaded / event.total) * 100));
                };
                xhr.onload = () => {
                  controller.signal.removeEventListener("abort", onAbort);
                  if (xhr.status >= 200 && xhr.status < 300) resolve();
                  else reject(new Error("Direct upload failed with status " + xhr.status));
                };
                xhr.onerror = () => {
                  controller.signal.removeEventListener("abort", onAbort);
                  reject(new Error("Network error during direct storage upload"));
                };
                xhr.onabort = () => {
                  controller.signal.removeEventListener("abort", onAbort);
                  reject(new Error("Direct storage upload cancelled"));
                };
                xhr.send(file);
              });

              const completeRes = await fetch("/api/media/direct-upload", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  path: directData.path,
                  fileName: file.name,
                  fileType: directData.fileType || file.type,
                  fileSize: file.size,
                  width: dims.width || (isVidFile ? 1920 : 1080),
                  height: dims.height || (isVidFile ? 1080 : 1080),
                  duration: isVidFile ? (dims.duration || 30) : null,
                }),
                signal: controller.signal,
              });

              if (completeRes.ok) {
                const assetData = await completeRes.json();
                if (assetData.asset?.id) {
                  uploadedAssetsCache.current.set(file, assetData.asset.id);
                  return assetData.asset.id as string;
                }
              }
            }
          }
        } catch (directErr) {
          if (controller.signal.aborted) throw new Error("Upload cancelled");
          console.warn("Direct upload fallback to standard API route:", directErr);
        }

        if (controller.signal.aborted) throw new Error("Upload cancelled");

        // 2. Standard Fallback
        const form = new FormData();
        form.append("file", file);
        const id = await new Promise<string>((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          const onAbort = () => xhr.abort();
          controller.signal.addEventListener("abort", onAbort, { once: true });
          if (!isBackground) uploadRequest.current = xhr;
          xhr.open("POST", "/api/media/upload");
          xhr.responseType = "json";
          xhr.upload.onprogress = (event) => {
            if (!isBackground && event.lengthComputable) setUploadProgress(Math.round(event.loaded / event.total * 100));
          };
          xhr.onload = () => {
            controller.signal.removeEventListener("abort", onAbort);
            if (xhr.status >= 200 && xhr.status < 300 && xhr.response?.asset?.id) resolve(xhr.response.asset.id);
            else reject(new Error(xhr.response?.error || "Media upload failed"));
          };
          xhr.onerror = () => {
            controller.signal.removeEventListener("abort", onAbort);
            reject(new Error("Could not reach the upload service"));
          };
          xhr.onabort = () => {
            controller.signal.removeEventListener("abort", onAbort);
            reject(new Error("Upload cancelled"));
          };
          xhr.send(form);
        });
        uploadedAssetsCache.current.set(file, id);
        return id;
      } finally {
        if (uploadControllersRef.current.get(file) === controller) {
          uploadControllersRef.current.delete(file);
          inFlightUploadsRef.current.delete(file);
        }
        if (!isBackground) {
          uploadRequest.current = null;
          setUploadProgress(null);
        }
      }
    })();

    inFlightUploadsRef.current.set(file, task);
    return task;
  }

  const preUploadFiles = (files: File[]) => {
    for (const file of files) {
      if (uploadedAssetsCache.current.has(file) || inFlightUploadsRef.current.has(file)) continue;
      void storeFile(file, { background: true })
        .then((id) => {
          setMediaItems((prev) => prev.map((entry) => (entry.file === file && !entry.assetId ? { ...entry, assetId: id } : entry)));
        })
        .catch(() => {
          // Silent background pre-upload; handleSubmit retries with visible error if still needed.
        });
    }
  };

  async function publishUpload(file: File) {
    setIsPublishing(true);
    setAutoUploadError(null);
    const notice = toast.loading("Uploading and validating file...");
    try {
      const mediaAssetId = await storeFile(file);
      toast.loading("Analyzing your upload and queuing the post...", { id: notice });
      const queueUpload = () => fetch("/api/automation/uploads", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mediaAssetId }), signal: AbortSignal.timeout(120_000),
      });
      let response = await queueUpload().catch((error: unknown) => {
        if (error instanceof TypeError || (error instanceof DOMException && error.name === "TimeoutError")) return null;
        throw error;
      });
      if (!response || response.status >= 500) {
        toast.loading("Retrying analysis of your stored upload...", { id: notice });
        response = await queueUpload();
      }
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.post?.id) throw new Error(data?.error || "Could not confirm the post was queued. Check History or retry the attached upload.");
      toast.success(data.duplicate ? "This upload already exists in publishing history" : "Post queued. Follow its progress in History.", { id: notice });
      router.push(`/dashboard/history?post=${encodeURIComponent(data.post.id)}`);
    } catch (error) {
      const timedOut = error instanceof DOMException && error.name === "TimeoutError";
      const message = timedOut ? "Upload analysis timed out. Check History or retry the attached upload." :
        error instanceof Error ? error.message : "Automatic publishing failed";
      setAutoUploadError(message);
      toast.error(message, { id: notice });
    } finally {
      setIsPublishing(false);
    }
  }

  const chooseFiles = async (rawFiles: File[], append = false) => {
    if (!rawFiles.length || isGenerating || isPublishing) return;
    const publishThisUpload = uploadPublishing && publishNextUpload && !draftId && !append && rawFiles.length === 1;
    if (!append) setPublishNextUpload(false);

    const firstVid = rawFiles.find((f) => f.type.startsWith("video/"));
    if (firstVid) {
      if (firstVid.size > 150 * 1024 * 1024) {
        toast.error("Video exceeds 150MB limit.");
        return;
      }
      if (rawFiles.length > 1 || (append && mediaItems.some((m) => !m.isVideo))) {
        toast("Attached video alone (social networks do not mix photos and video in the same carousel).", { icon: "🎬" });
      }
      mediaItems.forEach((m) => cancelFileUpload(m.file));
      clearGeneratedCaptions();
      setAutoUploadError(null);
      const basePlatforms = selectedPlatforms.length ? selectedPlatforms : [activeTab];
      const targetPlatforms = connectedPlatforms.includes("youtube") && !basePlatforms.includes("youtube")
        ? [...basePlatforms, "youtube" as ActivePlatform]
        : basePlatforms;
      setSelectedPlatforms(targetPlatforms);
      const defaultTitle = firstVid.name.replace(/\.[^/.]+$/, "").replace(/[-_]/g, " ").slice(0, 100);
      setPlatformContents((prev) => ({
        ...prev,
        youtube: { ...prev.youtube, title: prev.youtube.title || defaultTitle },
      }));
      const objectUrl = URL.createObjectURL(firstVid);
      createdBlobUrls.current.add(objectUrl);
      setMediaItems([{
        key: `${firstVid.name}-${objectUrl}`,
        file: firstVid,
        rawFile: firstVid,
        previewUrl: objectUrl,
        isVideo: true,
        name: firstVid.name,
      }]);
      toast("Video attached: YouTube, Instagram Reels, Facebook, LinkedIn & WhatsApp ready!", { icon: "🎬", duration: 3500 });
      if (publishThisUpload) void publishUpload(firstVid);
      else {
        preUploadFiles([firstVid]);
        if (autoGenerate) {
          destinationChosen.current = true;
          void handleGenerateAI([firstVid], targetPlatforms);
        }
      }
      return;
    }

    const imageFiles = rawFiles.filter((f) => !f.type.startsWith("video/"));
    for (const img of imageFiles) {
      if (img.size > 15 * 1024 * 1024) {
        toast.error(`${img.name} exceeds the 15MB photo upload limit.`);
        return;
      }
    }

    const existingPhotos = append ? mediaItems.filter((m) => !m.isVideo) : [];
    const availableSlots = Math.max(0, 10 - existingPhotos.length);
    if (availableSlots === 0) {
      toast.info("Carousels allow up to 10 photos per post.");
      return;
    }
    const acceptedImages = imageFiles.slice(0, availableSlots);
    if (imageFiles.length > availableSlots) {
      toast.info(`Capped to 10 photos (selected first ${availableSlots} additional photo${availableSlots === 1 ? "" : "s"}).`);
    }

    if (!append) {
      mediaItems.forEach((m) => cancelFileUpload(m.file));
      clearGeneratedCaptions();
    }
    setAutoUploadError(null);

    const newEntries: SelectedMediaEntry[] = await Promise.all(
      acceptedImages.map(async (rawFile, idx) => {
        let formatted = rawFile;
        try {
          const res = await formatImageForInstagram(rawFile);
          if (res !== rawFile) formatted = res;
        } catch {
          // Fall back to original file
        }
        const objectUrl = URL.createObjectURL(formatted);
        createdBlobUrls.current.add(objectUrl);
        return {
          key: `${rawFile.name}-${objectUrl}-${idx}`,
          file: formatted,
          rawFile,
          previewUrl: objectUrl,
          isVideo: false,
          name: rawFile.name,
        };
      })
    );

    const combined = [...existingPhotos, ...newEntries].slice(0, 10);
    setMediaItems(combined);

    const basePlatforms = selectedPlatforms.length ? selectedPlatforms : [activeTab];
    const nonYt = basePlatforms.filter((p) => p !== "youtube");
    const targetPlatforms: ActivePlatform[] = nonYt.length
      ? nonYt
      : (["instagram", "facebook", "linkedin", "whatsapp"] as ActivePlatform[]);
    setSelectedPlatforms(targetPlatforms);
    if (!targetPlatforms.includes(activeTab)) setActiveTab(targetPlatforms[0]);

    if (basePlatforms.includes("youtube")) {
      toast(
        combined.length > 1
          ? `${combined.length} photos attached as a carousel (click 'Convert to Video' to turn all slides into a YouTube video).`
          : "Photo attached for Instagram, Facebook, LinkedIn & WhatsApp. (YouTube is video-only; click 'Convert to Video' to include YouTube).",
        { icon: "📷", duration: 4000 }
      );
    } else {
      toast(
        combined.length > 1
          ? `${combined.length} photos attached as a carousel — generating captions!`
          : "Photo attached: generating captions for all channels!",
        { icon: "📷", duration: 3500 }
      );
    }

    if (publishThisUpload && combined.length === 1 && combined[0].file) {
      void publishUpload(combined[0].file);
    } else {
      preUploadFiles(newEntries.map((e) => e.file).filter((f): f is File => Boolean(f)));
      if (autoGenerate) {
        destinationChosen.current = true;
        const allPhotosForAi = combined.map((e) => e.rawFile || e.file).filter((f): f is File => Boolean(f));
        void handleGenerateAI(allPhotosForAi.length ? allPhotosForAi : acceptedImages, targetPlatforms);
      }
    }
  };

  const chooseFile = async (rawFile?: File) => {
    if (rawFile) await chooseFiles([rawFile], false);
  };

  const removeMediaItem = (index: number) => {
    if (isGenerating || isPublishing) return;
    setMediaItems((prev) => {
      const target = prev[index];
      cancelFileUpload(target?.file);
      if (target?.previewUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(target.previewUrl);
        createdBlobUrls.current.delete(target.previewUrl);
      }
      const next = prev.filter((_, idx) => idx !== index);
      if (next.length === 0) clearGeneratedCaptions();
      return next;
    });
  };

  const moveSlide = (index: number, delta: -1 | 1) => {
    if (isGenerating || isPublishing) return;
    setMediaItems((prev) => {
      const targetIdx = index + delta;
      if (targetIdx < 0 || targetIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(targetIdx, 0, moved);
      return copy;
    });
  };

  const removeFile = () => {
    if (isGenerating || isPublishing) return;
    clearGeneratedCaptions();
    for (const item of mediaItems) {
      if (item.previewUrl?.startsWith("blob:")) {
        URL.revokeObjectURL(item.previewUrl);
        createdBlobUrls.current.delete(item.previewUrl);
      }
    }
    setMediaItems([]);
  };

  const updateCurrentTitle = (newTitle: string) => {
    setPlatformContents((prev) => ({
      ...prev,
      [activeTab]: { ...prev[activeTab], title: newTitle },
    }));
  };

  const updateCurrentCaption = (newCaption: string) => {
    setPlatformContents((prev) => ({
      ...prev,
      [activeTab]: { ...prev[activeTab], caption: newCaption, generatedCaption: false },
    }));
  };

  const updateCurrentHashtags = (newHashtags: string) => {
    setPlatformContents((prev) => ({
      ...prev,
      [activeTab]: { ...prev[activeTab], hashtags: newHashtags },
    }));
  };

  const handleConvertToVideo = async () => {
    if (mediaItems.length === 0 || isVideo) return;
    setIsConvertingVideo(true);
    const notice = toast.loading(
      mediaItems.length > 1
        ? `Converting ${mediaItems.length} photos into a 1080p MP4 slideshow for YouTube...`
        : "Converting photo to 30s 1080p MP4 for YouTube..."
    );
    try {
      const filesForVideo = (await Promise.all(
        mediaItems.map(async (item, idx) => {
          if (item.file) return item.file;
          const res = await fetch(item.previewUrl);
          if (!res.ok) return null;
          const blob = await res.blob();
          return new File([blob], item.name || `slide-${idx + 1}.jpg`, { type: blob.type || "image/jpeg" });
        })
      )).filter((f): f is File => Boolean(f));

      if (!filesForVideo.length) throw new Error("Could not read image files for conversion.");

      const videoFile = filesForVideo.length > 1
        ? await convertImagesToSlideshowVideo(filesForVideo, 4)
        : await convertImageToVideo(filesForVideo[0], 30);
      await chooseFile(videoFile);
      toast.success("1080p MP4 generated for YouTube!", { id: notice });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Video conversion failed", { id: notice });
    } finally {
      setIsConvertingVideo(false);
    }
  };

  const handleAutoFormatPhoto = async (format: "jpeg" | "png") => {
    if (mediaItems.length === 0 || isVideo) return;
    setTargetPhotoFormat(format);
    const notice = toast.loading(`Formatting photo${mediaItems.length > 1 ? "s" : ""} to standard 1080p ${format.toUpperCase()}...`);
    try {
      const updated = await Promise.all(
        mediaItems.map(async (item, idx) => {
          let srcFile = item.file;
          if (!srcFile && item.previewUrl) {
            const res = await fetch(item.previewUrl).catch(() => null);
            if (res?.ok) {
              const blob = await res.blob();
              srcFile = new File([blob], item.name || `photo-${idx + 1}.jpg`, { type: blob.type || "image/jpeg" });
            }
          }
          if (!srcFile) return item;
          const formatted = await autoFormatImage(srcFile, { format, targetRatio: "auto" });
          const nextUrl = URL.createObjectURL(formatted);
          createdBlobUrls.current.add(nextUrl);
          if (item.previewUrl.startsWith("blob:")) {
            URL.revokeObjectURL(item.previewUrl);
            createdBlobUrls.current.delete(item.previewUrl);
          }
          return {
            ...item,
            file: formatted,
            previewUrl: nextUrl,
            assetId: undefined,
          };
        })
      );
      setMediaItems(updated);
      toast.success(`Formatted to 1080p ${format.toUpperCase()}`, { id: notice });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Formatting failed", { id: notice });
    }
  };

  const handleGenerateAI = async (attachedFiles?: File | File[], platforms = selectedPlatforms) => {
    const providedList = Array.isArray(attachedFiles)
      ? attachedFiles
      : attachedFiles
        ? [attachedFiles]
        : [];
    const currentFiles = mediaItems
      .map((item) => item.rawFile || item.file)
      .filter((f): f is File => Boolean(f));
    let filesToInspect: Blob[] = providedList.length > 0 ? providedList : currentFiles;
    const isVid = filesToInspect[0]
      ? filesToInspect[0].type.startsWith("video/")
      : isVideo;
    const rawPlatforms = platforms.length ? platforms : (selectedPlatforms.length ? selectedPlatforms : [activeTab]);
    const targetPlatforms = rawPlatforms.filter((platform) => isVid || platform !== "youtube");
    if (!targetPlatforms.length) targetPlatforms.push("instagram");
    const effectivePrompt = providedList.length ? undefined : topicPrompt.trim() || undefined;
    if (filesToInspect.length === 0 && mediaItems.length === 0 && !effectivePrompt) {
      toast.error("Attach media or enter context to generate captions.");
      return;
    }

    setIsGenerating(true);
    const notice = toast.loading(
      isVid
        ? "Generating video captions, titles & hashtags..."
        : mediaItems.length > 1 || filesToInspect.length > 1
          ? `Analyzing ${Math.max(mediaItems.length, filesToInspect.length)} carousel photos for captions...`
          : "Generating photo captions & hashtags..."
    );
    try {
      if (!providedList.length && mediaItems.length > 0) {
        const fetched = (await Promise.all(
          mediaItems.map(async (item) => {
            if (item.rawFile || item.file) return item.rawFile || item.file;
            if (!item.assetId && !item.previewUrl) return null;
            const urlToFetch = item.assetId
              ? await fetch("/api/media/" + encodeURIComponent(item.assetId))
                  .then((r) => (r.ok ? r.json() : null))
                  .then((d) => d?.previewUrl as string | undefined)
                  .catch(() => undefined)
              : item.previewUrl;
            if (!urlToFetch) return null;
            const res = await fetch(urlToFetch).catch(() => null);
            return res?.ok ? res.blob() : null;
          })
        )).filter((b): b is Blob => Boolean(b));
        if (fetched.length !== mediaItems.length) throw new Error("Could not read all attached media. Reattach the missing file and try again.");
        filesToInspect = fetched;
      }

      const media = filesToInspect.length === 0
        ? { isMediaVideo: false }
        : isVid || filesToInspect.length === 1
          ? await prepareMediaPreview(filesToInspect[0], isVid)
          : await prepareMultiImagePreviews(filesToInspect);
      const sendAsVideo = Boolean(isVid && "mediaFrames" in media && media.mediaFrames?.length);

      const res = await fetch("/api/ai/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...media,
          isMediaVideo: sendAsVideo,
          prompt: effectivePrompt,
          userPrompt: effectivePrompt,
          language,
          tone,
          captionLength: "detailed",
          hashtagLimit,
          includeCampusHashtags: autoIncludeRathinamTags,
          targetPlatforms,
          alternatives: true,
        }),
      });
      const rawText = await res.text();
      let result: any;
      try {
        result = JSON.parse(rawText);
      } catch {
        throw new Error(`AI service returned invalid response (HTTP ${res.status})`);
      }
      if (!res.ok) throw new Error(result.error || "Could not generate captions");
      setSummary(result.data?.summary || "");
      setPlatformContents((previous) => {
        const updated = { ...previous };
        for (const p of targetPlatforms) {
          const variant = result.variants?.[p];
          const current = previous[p];
          const autoGeneration = providedList.length > 0;
          const manualCaption = current.caption.trim() && !current.generatedCaption;
          if (variant && !(autoGeneration && manualCaption) && (autoGeneration || current.caption === platformContents[p].caption)) {
            const rawTags = variant.hashtags || [];
            const tags = autoIncludeRathinamTags
              ? mergeHashtags(rawTags, RATHINAM_DEFAULT_AUTO_TAGS, 30, true)
              : parseHashtagList(rawTags).slice(0, 30).join(" ");
            updated[p] = {
              ...variant,
              caption: variant.caption,
              generatedCaption: true,
              title: variant.title || previous[p].title || result.data?.summary?.slice(0, 100),
              hashtags: tags,
              youtubePrivacy: previous[p].youtubePrivacy,
            };
          }
        }
        return updated;
      });
      toast.success(
        isVid
          ? `Video captions & titles ready (${result.source || "AI"})!`
          : `Photo captions ready (${result.source || "AI"})!`,
        { id: notice }
      );
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not generate captions", { id: notice });
    } finally {
      setIsGenerating(false);
    }
  };

  const handleSubmit = async (isDraft = false, queueNext = false) => {
    const customSchedule = isScheduled && !queueNext;
    if (!selectedPlatforms.length) {
      toast.error("Select at least one destination platform.");
      return;
    }
    if (!isDraft && selectedPlatforms.includes("whatsapp") && (isScheduled || review || queueNext)) {
      toast.error("Remove WhatsApp from this post to schedule it or send it for approval.");
      return;
    }
    const ytVideoTitle = platformContents.youtube.title?.trim() || topicPrompt.trim();
    if (!isDraft) {
      const missing = selectedPlatforms.find((p) => !platformContents[p].caption.trim());
      if (missing) {
        setActiveTab(missing);
        setMobileStep(2);
        const name = PLATFORMS.find((platform) => platform.id === missing)?.name || missing;
        toast.error(`Add a caption for ${name}.`);
        return;
      }
      if (selectedPlatforms.includes("instagram") && mediaItems.length === 0) {
        toast.error("Instagram requires a photo, carousel, or video to publish. Please attach media in Step 2.");
        setMobileStep(2);
        return;
      }
      if (selectedPlatforms.includes("youtube") && mediaItems.length === 0) {
        toast.error("YouTube requires a video file. Please attach an MP4/MOV video in Step 2.");
        setMobileStep(2);
        return;
      }
      if (selectedPlatforms.includes("youtube") && !isVideo) {
        toast.error("YouTube only accepts video files. Deselect YouTube or click 'Convert to Video' in Step 2.");
        setMobileStep(2);
        return;
      }
      if (selectedPlatforms.includes("youtube") && !ytVideoTitle) {
        toast.error("YouTube requires a video title.");
        return;
      }
      if (customSchedule && (!scheduledDateTime || !Number.isFinite(Date.parse(scheduledDateTime)))) {
        toast.error("Choose a future schedule date and time.");
        return;
      }
    }

    const whatsappPhone = whatsappRecipient.replace(/[\s()+-]/g, "");
    if (!isDraft && selectedPlatforms.includes("whatsapp") && !/^[1-9]\d{7,14}$/.test(whatsappPhone)) {
      setMobileStep(3);
      toast.error("Enter a WhatsApp recipient with a country code.");
      return;
    }
    setIsPublishing(true);
    const notice = toast.loading(isDraft ? "Saving draft..." : customSchedule ? "Scheduling post..." : "Publishing to channels...");
    try {
      let assetIds: string[] = [];
      if (mediaItems.length > 0) {
        const uncachedCount = mediaItems.filter((item) => !item.assetId && item.file && !uploadedAssetsCache.current.has(item.file)).length;
        if (uncachedCount > 1) {
          toast.loading(`Uploading ${uncachedCount} media files in parallel...`, { id: notice });
        }
        const resolvedPairs = await Promise.all(
          mediaItems.map(async (item) => {
            if (item.assetId) return { entry: item, id: item.assetId };
            if (!item.file) return { entry: item, id: undefined };
            const cached = uploadedAssetsCache.current.get(item.file);
            if (cached) return { entry: { ...item, assetId: cached }, id: cached };
            const id = await storeFile(item.file);
            return { entry: { ...item, assetId: id }, id };
          })
        );
        const updatedEntries = resolvedPairs.map((pair) => pair.entry);
        assetIds = resolvedPairs.map((pair) => pair.id).filter((id): id is string => Boolean(id));
        setMediaItems(updatedEntries);
      }
      const mediaAssetId = assetIds[0];

      const socialPlatforms = selectedPlatforms.filter((p): p is SocialPlatform => p !== "whatsapp");
      const hasSocial = socialPlatforms.length > 0;
      const hasWhatsApp = selectedPlatforms.includes("whatsapp");

      const postVariants = socialPlatforms.map((platform) => {
        const rawTags = platformContents[platform].hashtags.split(/\s+/).filter((t) => t.length > 1);
        const finalTags = autoIncludeRathinamTags
          ? parseHashtagList([...rawTags, ...RATHINAM_DEFAULT_AUTO_TAGS]).slice(0, 30)
          : parseHashtagList(rawTags).slice(0, 30);
        return {
          platform,
          caption: platformContents[platform].caption,
          title: platform === "youtube" ? ytVideoTitle : (platformContents[platform].title?.trim() || undefined),
          hashtags: finalTags,
          keywords: platform === "youtube"
            ? Array.from(new Set(["Rathinam Technical Campus", "RTC Coimbatore", ...(platformContents[platform].keywords || [])])).slice(0, 15)
            : platformContents[platform].keywords,
          youtube_privacy: platform === "youtube" ? (platformContents.youtube.youtubePrivacy || "public") : undefined,
          alt_text: platformContents[platform].alt_text,
        };
      });

      // Resolve ALL user-selected accounts per platform (supports multiple Facebook pages / channels)
      const targets = socialPlatforms.flatMap((platform) => {
        const selected = accounts.filter((a) => a.platform === platform && accountIds.includes(a.id));
        const resolved = selected.length > 0 ? selected : accounts.filter((a) => a.platform === platform).slice(0, 1);
        return resolved.map((matching) => ({ social_account_id: matching.id, platform }));
      });

      if (!isDraft && !hasWhatsApp && targets.length === 0) {
        toast.error("Please connect at least one active channel account before publishing.", { id: notice });
        setIsPublishing(false);
        return;
      }

      const unconnected = socialPlatforms.filter((p) => !accounts.some((a) => a.platform === p && a.status === "active"));
      if (!isDraft && unconnected.length > 0) {
        const names = unconnected.map((p) => PLATFORMS.find((pl) => pl.id === p)?.name || p).join(", ");
        toast.error(`Please connect an account for ${names} in Accounts first, or deselect ${names} to publish now.`, { id: notice });
        setIsPublishing(false);
        return;
      }

      if (!isDraft && hasWhatsApp && !accounts.some((a) => a.platform === "whatsapp" && a.status === "active")) {
        toast.error("OpenWA WhatsApp session is offline. Link a device from the WhatsApp page.", { id: notice });
        setIsPublishing(false);
        return;
      }

      const titlePlatform = activeTab !== "whatsapp" ? activeTab : (socialPlatforms[0] || activeTab);
      const postTitle = (selectedPlatforms.includes("youtube") ? ytVideoTitle : platformContents[titlePlatform].title?.trim()) ||
        platformContents[titlePlatform].caption.slice(0, 50) || "Social Post";

      const baseScheduleMs = customSchedule ? Date.parse(scheduledDateTime) : NaN;
      const recurrences = customSchedule && !review && !isDraft && Number.isFinite(baseScheduleMs) && weeklyOccurrences > 1
        ? Array.from({ length: Math.min(weeklyOccurrences - 1, 7) }, (_, idx) =>
            new Date(baseScheduleMs + (idx + 1) * 7 * 86_400_000).toISOString()
          )
        : [];

      // Dispatch social platforms and OpenWA WhatsApp concurrently for lowest publish latency
      const socialPromise: Promise<{ ok: boolean; data: any; errorMsg?: string }> = hasSocial
        ? (async () => {
            try {
              const res = await fetch("/api/posts/create", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  title: postTitle,
                  status: isDraft ? "draft" : review ? "pending" : customSchedule ? "scheduled" : "queued",
                  draft: isDraft,
                  replaceDraft: Boolean(draftId),
                  requestId: draftId || undefined,
                  publishingMode: review ? "manual_approval" : "automatic",
                  queueNext,
                  targetPlatforms: socialPlatforms,
                  accountIds: targets.map((t) => t.social_account_id),
                  mediaAssetId: mediaAssetId || null,
                  mediaAssetIds: assetIds,
                  variants: postVariants,
                  postVariants: postVariants,
                  postTargets: isDraft ? [] : targets,
                  scheduledFor: customSchedule ? new Date(scheduledDateTime).toISOString() : null,
                  recurrences,
                }),
              });
              const payload = await res.json().catch(() => null);
              if (!res.ok) return { ok: false, data: payload, errorMsg: payload?.error || "Failed to save post" };
              return { ok: true, data: payload };
            } catch (err) {
              return { ok: false, data: null, errorMsg: err instanceof Error ? err.message : "Failed to save post" };
            }
          })()
        : Promise.resolve({ ok: true, data: null });

      const waPromise: Promise<{ dispatched: boolean; errorMsg: string }> =
        hasWhatsApp && !isDraft
          ? (async () => {
              try {
                const waAccount = accounts.find((a) => a.platform === "whatsapp");
                if (!waAccount) throw new Error("Link a WhatsApp device before sending.");
                const waText = platformContents.whatsapp.caption.trim() ||
                               platformContents[titlePlatform]?.caption?.trim() ||
                               topicPrompt.trim();
                const waRawTags = platformContents.whatsapp.hashtags.trim();
                const waTags = autoIncludeRathinamTags
                  ? mergeHashtags(waRawTags, RATHINAM_DEFAULT_AUTO_TAGS, 30, false)
                  : waRawTags;
                const fullMessage = [waText, waTags].filter(Boolean).join("\n\n");

                const waRes = await fetch("/api/whatsapp/send", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    phoneNumber: whatsappPhone,
                    sessionId: waAccount.id.replace(/^whatsapp-/, ""),
                    message: fullMessage,
                    ...(assetIds.length > 0 ? { mediaAssetIds: assetIds } : {}),
                  }),
                });
                const waData = await waRes.json().catch(() => ({}));
                if (waRes.ok && waData.success) {
                  return { dispatched: true, errorMsg: "" };
                }
                const msg = waData.error || "WhatsApp rejected the delivery.";
                console.warn("WhatsApp publish warning:", msg);
                return { dispatched: false, errorMsg: msg };
              } catch (waErr) {
                const msg = waErr instanceof Error ? waErr.message : "WhatsApp dispatch error";
                console.warn("WhatsApp dispatch error:", waErr);
                return { dispatched: false, errorMsg: msg };
              }
            })()
          : Promise.resolve({ dispatched: false, errorMsg: "" });

      const [socialResult, waResult] = await Promise.all([socialPromise, waPromise]);
      const data = socialResult.data;
      const waDispatched = waResult.dispatched;
      const waErrorMsg = waResult.errorMsg;

      if (hasSocial && !socialResult.ok) {
        const suffix = waDispatched ? " (WhatsApp was already sent.)" : "";
        throw new Error(`${socialResult.errorMsg || "Failed to save post"}${suffix}`);
      }

      if (!hasSocial && hasWhatsApp) {
        if (waDispatched) toast.success("WhatsApp message sent", { id: notice });
        else toast.error(waErrorMsg || "WhatsApp did not confirm the send. Check the connection and try again.", { id: notice });
        if (waDispatched) router.push("/dashboard/whatsapp");
        return;
      }

      if (isDraft) {
        toast.success("Draft saved", { id: notice });
      } else if (review) {
        toast.success("Post sent for approval", { id: notice });
      } else if (customSchedule || queueNext) {
        toast.success("Post scheduled", { id: notice });
      } else {
        const resultTargets: { platform: string; status: string; error_message?: string }[] = data?.post?.post_targets || [];
        const okCount = resultTargets.filter((t) => t.status === "published" || t.status === "processing").length + (waDispatched ? 1 : 0);
        const failedTargets = resultTargets.filter((t) => t.status === "failed" || t.status === "reauthorization_required");
        const waFailed = hasWhatsApp && !waDispatched;
        const failedCount = failedTargets.length + (waFailed ? 1 : 0);
        if (failedCount > 0 && okCount === 0) {
          toast.error(
            `Publishing failed (${[...failedTargets.map((f) => f.platform), ...(waFailed ? ["whatsapp"] : [])].join(", ")}): ${failedTargets[0]?.error_message || waErrorMsg || "Check Accounts or History Audit"}`,
            { id: notice, duration: 7000 }
          );
        } else if (failedCount > 0) {
          toast.warning(
            `Published to ${okCount} channel${okCount === 1 ? "" : "s"}, ${failedCount} failed (${failedTargets[0]?.error_message || waErrorMsg || "inspect History"})`,
            { id: notice, duration: 7000 }
          );
        } else if (resultTargets.length > 0) {
          toast.success(`Published to all ${okCount} channel${okCount === 1 ? "" : "s"}!`, { id: notice });
        } else {
          toast.success("Post queued for publishing", { id: notice });
        }
      }
      router.push(isDraft ? "/dashboard/drafts" : review ? "/dashboard/approvals" :
        queueNext ? "/dashboard/queue" : "/dashboard/history");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not complete operation", { id: notice });
    } finally {
      setUploadProgress(null);
      setIsPublishing(false);
    }
  };

  const currentContent = platformContents[activeTab] || { caption: "", hashtags: "" };
  const currentPlatformMeta = PLATFORMS.find((p) => p.id === activeTab) || PLATFORMS[0];
  const previewAccount = accounts.find((account) => account.platform === activeTab && accountIds.includes(account.id));

  return (
    <div className="space-y-6">
      {/* Upload Progress Bar if active */}
      {uploadProgress !== null && (
        <div className="p-3 rounded-lg border border-primary/20 bg-accent space-y-1.5 animate-in fade-in">
          <div className="flex items-center justify-between text-xs text-accent-foreground font-medium">
            <span>Uploading media ({uploadProgress}%)...</span>
            <button type="button" onClick={() => uploadRequest.current?.abort()} className="underline hover:text-foreground">
              Cancel
            </button>
          </div>
          <div className="h-1.5 w-full bg-accent rounded-full overflow-hidden">
            <div className="h-full bg-primary transition-all duration-150" style={{ width: `${uploadProgress}%` }} />
          </div>
        </div>
      )}

      {/* Header with Title and Mobile Step Wizard */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 pb-4 border-b border-border/80">
        <div className="space-y-1">
          <p className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-primary uppercase tracking-[0.14em]">
            <Sparkles className="size-3.5" />
            <span>AI Publishing Studio</span>
          </p>
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-foreground">
            Create Post
          </h1>
          <p className="text-xs text-muted-foreground">
            Select channels, upload media (up to 150MB video), generate AI captions, and publish or schedule.
          </p>
        </div>

        {/* Mobile Step Navigator */}
        <div className="flex xl:hidden items-center p-1 rounded-lg bg-muted border border-border text-xs w-full sm:w-auto">
          <button
            type="button"
            onClick={() => setMobileStep(1)}
            className={cn(
              "flex-1 sm:flex-initial px-3 py-1.5 rounded-md font-medium transition-all text-center",
              mobileStep === 1 ? "bg-card text-foreground font-semibold shadow-xs" : "text-muted-foreground hover:text-foreground"
            )}
          >
            1. Channels &amp; Schedule
          </button>
          <button
            type="button"
            onClick={() => setMobileStep(2)}
            className={cn(
              "flex-1 sm:flex-initial px-3 py-1.5 rounded-md font-medium transition-all text-center",
              mobileStep === 2 ? "bg-card text-foreground font-semibold shadow-xs" : "text-muted-foreground hover:text-foreground"
            )}
          >
            2. Media &amp; Captions
          </button>
          <button
            type="button"
            onClick={() => setMobileStep(3)}
            className={cn(
              "flex-1 sm:flex-initial px-3 py-1.5 rounded-md font-medium transition-all text-center",
              mobileStep === 3 ? "bg-card text-foreground font-semibold shadow-xs" : "text-muted-foreground hover:text-foreground"
            )}
          >
            3. Preview &amp; Publish
          </button>
        </div>
      </div>

      {/* 3-Column Desktop Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
        
        {/* ======================================================== */}
        {/* COLUMN 1: Channels & Scheduling (3 cols / 25%)           */}
        {/* ======================================================== */}
        <div className={cn("xl:col-span-3 space-y-4", mobileStep !== 1 && "hidden xl:block")}>
          {/* Channels Selection */}
          <div className="rounded-xl border border-border bg-card p-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-border">
              <h2 className="text-xs font-semibold text-foreground">
                Channels
              </h2>
              <span className="text-[11px] text-muted-foreground">
                {selectedPlatforms.length} of {PLATFORMS.length}
              </span>
            </div>

            <div className="space-y-1.5">
              {PLATFORMS.map((platform) => {
                const isSelected = selectedPlatforms.includes(platform.id);
                const isConnected = connectedPlatforms.includes(platform.id);
                return (
                  <button
                    key={platform.id}
                    type="button"
                    onClick={() => togglePlatform(platform.id)}
                    className={cn(
                      "w-full p-2.5 rounded-lg border text-left transition-colors flex items-center justify-between group",
                      isSelected
                        ? "border-primary/50 bg-accent text-foreground"
                        : "border-border hover:bg-muted/40 text-muted-foreground"
                    )}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="size-7 rounded-md bg-background border border-border/80 shrink-0 flex items-center justify-center p-1">
                        <PlatformIcon platform={platform.id} className="size-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-foreground flex items-center gap-1.5">
                          <span>{platform.name}</span>
                          {isConnected ? (
                            <span className="size-1.5 rounded-full bg-emerald-500 shrink-0" title="Connected" />
                          ) : (
                            <span className="text-[10px] text-amber-600 dark:text-amber-400 font-mono">(Offline)</span>
                          )}
                        </div>
                        <p className="text-[10px] text-muted-foreground truncate">{platform.tag}</p>
                      </div>
                    </div>
                    <div
                      className={cn(
                        "size-4 rounded flex items-center justify-center border transition-colors shrink-0",
                        isSelected
                          ? "bg-primary text-primary-foreground border-primary"
                          : "border-border bg-background"
                      )}
                    >
                      {isSelected && <Check className="size-2.5 stroke-[3]" />}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Offline Destination Alert */}
            {selectedPlatforms.some((p) => !connectedPlatforms.includes(p)) && (
              <div className="p-2.5 rounded-lg border border-amber-200 dark:border-amber-900/60 bg-amber-50 dark:bg-amber-950/20 text-[11px] text-amber-800 dark:text-amber-300 space-y-1">
                <p>A selected channel is not connected yet.</p>
                <Link href="/dashboard/accounts" className="font-semibold underline block hover:text-foreground">
                  Connect channel in Accounts →
                </Link>
              </div>
            )}
          </div>

          {/* Account Multi-Selection */}
          {accounts.filter((a) => selectedPlatforms.includes(a.platform)).length > 0 && (
            <div className="rounded-xl border border-border bg-card p-4 space-y-2.5">
              <h2 className="text-xs font-semibold text-foreground pb-2 border-b border-border">
                Connected Profiles
              </h2>
              <div className="space-y-1.5">
                {accounts
                  .filter((a) => selectedPlatforms.includes(a.platform))
                  .map((account) => (
                    <label
                      key={account.id}
                      className="flex items-center gap-2 text-xs text-foreground cursor-pointer hover:bg-muted/40 p-1.5 rounded-md transition-colors"
                    >
                      <input
                        type="checkbox"
                        checked={accountIds.includes(account.id)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setAccountIds((curr) => (checked ? [...curr, account.id] : curr.filter((id) => id !== account.id)));
                        }}
                        className="rounded border-border text-primary focus:ring-primary"
                      />
                      <PlatformIcon platform={account.platform} className="size-3.5 shrink-0" />
                      <span className="truncate font-medium">{account.account_name}</span>
                    </label>
                  ))}
              </div>
            </div>
          )}

          {/* Scheduling Options */}
          <div className="rounded-xl border border-border bg-card p-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-border">
              <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Clock className="size-3.5 text-muted-foreground" />
                <span>Schedule Release</span>
              </span>
              <input
                type="checkbox"
                checked={isScheduled}
                onChange={(e) => setIsScheduled(e.target.checked)}
                className="size-4 rounded border-border text-primary cursor-pointer"
              />
            </div>

            <label className="flex items-center gap-2 text-xs text-muted-foreground cursor-pointer">
              <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />
              <span>Send to Approval Center</span>
            </label>
            {isScheduled && (
              <div className="space-y-3 pt-1">
                <div className="space-y-1.5">
                  <label className="text-[11px] font-medium text-foreground">Date &amp; Time (Local)</label>
                  <Input
                    type="datetime-local"
                    value={scheduledDateTime}
                    onChange={(e) => setScheduledDateTime(e.target.value)}
                    className="text-xs font-mono rounded-lg h-8"
                  />
                  <div className="flex flex-wrap gap-1">
                    {[
                      { label: "Tomorrow 9 AM", days: 1, hour: 9 },
                      { label: "Tomorrow 6 PM", days: 1, hour: 18 },
                      { label: "+3 Days 10 AM", days: 3, hour: 10 },
                    ].map((preset) => (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() => {
                          const target = new Date();
                          target.setDate(target.getDate() + preset.days);
                          target.setHours(preset.hour, 0, 0, 0);
                          const pad = (n: number) => String(n).padStart(2, "0");
                          setScheduledDateTime(
                            `${target.getFullYear()}-${pad(target.getMonth() + 1)}-${pad(target.getDate())}T${pad(target.getHours())}:00`
                          );
                        }}
                        className="rounded border border-border bg-muted/40 hover:bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground transition-colors"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {!review && (
                  <div className="flex items-center justify-between text-xs text-muted-foreground">
                    <span>Recurrence:</span>
                    <select
                      value={weeklyOccurrences}
                      onChange={(e) => setWeeklyOccurrences(Number(e.target.value))}
                      className="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                    >
                      {[1, 2, 3, 4, 8].map((n) => (
                        <option key={n} value={n}>
                          {n === 1 ? "Once" : `${n} weeks`}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Mobile Continue Button */}
          <div className="xl:hidden pt-2">
            <Button
              type="button"
              variant="stitch"
              onClick={() => setMobileStep(2)}
              className="w-full h-10 text-xs font-medium gap-1.5 bg-primary hover:brightness-110 text-primary-foreground"
            >
              <span>Continue to Media &amp; Captions</span>
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>

        {/* ======================================================== */}
        {/* COLUMN 2: Media, Content & AI Assistant (5 cols / 45%)   */}
        {/* ======================================================== */}
        <div className={cn("xl:col-span-5 space-y-4", mobileStep !== 2 && "hidden xl:block")}>
          {/* Media Upload & Preview */}
          <div className="rounded-xl border border-border bg-card p-4 space-y-3.5">
            {/* Hidden Input Refs for Explicit Photo (multi-select up to 10) vs Video Triggers */}
            <input
              ref={photoInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              multiple
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                const append = appendPhotosRef.current;
                appendPhotosRef.current = false;
                if (files.length) void chooseFiles(files, append);
                e.target.value = "";
              }}
              className="sr-only"
            />
            <input
              ref={videoInputRef}
              type="file"
              accept="video/mp4,video/quicktime,video/webm"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void chooseFile(f);
                e.target.value = "";
              }}
              className="sr-only"
            />

            <div className="flex items-center justify-between pb-2 border-b border-border">
              <div className="space-y-0.5">
                <h2 className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <span>Media Asset</span>
                  <span className="text-[10px] font-normal text-muted-foreground">
                    ({mediaItems.length > 0
                      ? isVideo
                        ? "Video File"
                        : mediaItems.length > 1
                          ? `Carousel (${mediaItems.length}/10 Photos)`
                          : "Photo File"
                      : "Choose Photos (1–10) or Video"})
                  </span>
                </h2>
              </div>
              <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
                <input
                  type="checkbox"
                  checked={autoGenerate}
                  onChange={(e) => setAutoGenerate(e.target.checked)}
                  className="rounded border-border text-primary"
                />
                <span>Auto-generate captions</span>
              </label>
            </div>

            {!draftId && (
              <div className="space-y-2">
                <UploadPublishingSettings onEnabledChange={setUploadPublishing} busy={isPublishing || isGenerating} />
                {uploadPublishing && (
                  <label className="flex items-center gap-2 text-xs text-muted-foreground">
                    <input
                      type="checkbox"
                      checked={publishNextUpload}
                      disabled={isPublishing || isGenerating}
                      onChange={(event) => setPublishNextUpload(event.target.checked)}
                    />
                    Publish the next single-file upload to the saved destinations
                  </label>
                )}
                {uploadPublishing && autoUploadError && mediaItems.length === 1 && mediaItems[0].file && (
                  <div role="alert" className="space-y-2">
                    <p className="text-xs text-destructive">{autoUploadError}</p>
                    <Button type="button" variant="outline" disabled={isPublishing || isGenerating}
                      onClick={() => { const file = mediaItems[0]?.file; if (file) void publishUpload(file); }}>
                      Retry automatic publishing
                    </Button>
                  </div>
                )}
              </div>
            )}

            {/* Explicit Choice: Photo Card vs Video Card */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => {
                  appendPhotosRef.current = false;
                  photoInputRef.current?.click();
                }}
                className={cn(
                  "p-3 rounded-lg border text-left transition-all flex flex-col justify-between group cursor-pointer relative",
                  mediaPreview && !isVideo
                    ? "border-primary bg-accent ring-1 ring-primary/40"
                    : "border-border hover:border-primary/45 bg-background hover:bg-muted/30"
                )}
              >
                <div className="flex items-center justify-between w-full mb-1">
                  <div className="size-7 rounded-md bg-accent flex items-center justify-center text-primary ">
                    {mediaItems.length > 1 && !isVideo ? <Layers className="size-4" /> : <ImageIcon className="size-4" />}
                  </div>
                  {mediaPreview && !isVideo ? (
                    <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="size-3" /> {mediaItems.length > 1 ? `${mediaItems.length} Photos` : "Attached"}
                    </span>
                  ) : (
                    <span className="text-[9px] uppercase tracking-wider text-muted-foreground font-mono">1–10 Photos</span>
                  )}
                </div>
                <div>
                  <div className="text-xs font-semibold text-foreground flex items-center gap-1">
                    <span>Upload Photo(s)</span>
                  </div>
                  <p className="text-[10px] text-muted-foreground mt-0.5">
                    Single or Multi-Image Carousel
                  </p>
                  <p className="text-[9px] text-primary font-medium mt-1">
                    Instagram • Facebook • LinkedIn
                  </p>
                </div>
              </button>

              <button
                type="button"
                onClick={() => videoInputRef.current?.click()}
                className={cn(
                  "p-3 rounded-lg border text-left transition-all flex flex-col justify-between group cursor-pointer relative",
                  mediaPreview && isVideo
                    ? "border-primary bg-accent ring-1 ring-primary/40"
                    : "border-border hover:border-primary/45 bg-background hover:bg-muted/30"
                )}
              >
                <div className="flex items-center justify-between w-full mb-1">
                  <div className="size-7 rounded-md bg-accent flex items-center justify-center text-primary ">
                    <Video className="size-4" />
                  </div>
                  {mediaPreview && isVideo ? (
                    <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="size-3" /> Attached
                    </span>
                  ) : (
                    <span className="text-[9px] uppercase tracking-wider text-muted-foreground font-mono">Video</span>
                  )}
                </div>
                <div>
                  <div className="text-xs font-semibold text-foreground flex items-center gap-1">
                    <span>Upload Video</span>
                  </div>
                  <p className="text-[10px] text-muted-foreground mt-0.5">
                    MP4, QuickTime, WebM
                  </p>
                  <p className="text-[9px] text-primary font-medium mt-1">
                    YouTube Only Video • Reels • All
                  </p>
                </div>
              </button>
            </div>

            {/* Media Preview or Drag & Drop Zone */}
            {mediaPreview ? (
              <div className="relative rounded-lg border border-border overflow-hidden bg-muted/20">
                {isVideo ? (
                  <video
                    src={mediaPreview}
                    controls
                    onLoadedMetadata={(e) => {
                      const sec = e.currentTarget.duration;
                      if (Number.isFinite(sec)) {
                        setMediaItems((prev) => prev.map((m, idx) => (idx === 0 ? { ...m, duration: Math.round(sec) } : m)));
                      }
                    }}
                    className="w-full max-h-56 object-contain bg-black/70"
                  />
                ) : (
                  <div className="space-y-2 p-2">
                    <img src={mediaPreview} alt="Attached asset" className="w-full max-h-52 object-contain mx-auto rounded" />
                    {/* Multi-Image Carousel Strip & Ordering Controls */}
                    <div className="flex items-center gap-2 overflow-x-auto pb-1 pt-1 border-t border-border/60">
                      {mediaItems.map((item, idx) => (
                        <div key={item.key} className="relative shrink-0 w-16 rounded-md border border-border bg-card overflow-hidden">
                          <div className="relative aspect-square bg-black/5">
                            <img src={item.previewUrl} alt={`Slide ${idx + 1}`} className="w-full h-full object-cover" />
                            <span className="absolute top-0.5 left-0.5 rounded bg-black/75 px-1 text-[9px] font-mono text-white">
                              {idx === 0 ? "Cover" : idx + 1}
                            </span>
                            <button
                              type="button"
                              aria-label={`Remove slide ${idx + 1}`}
                              onClick={() => removeMediaItem(idx)}
                              className="absolute top-0.5 right-0.5 h-4 w-4 rounded-full bg-rose-600 text-white flex items-center justify-center hover:bg-rose-700 cursor-pointer"
                            >
                              <X className="size-2.5" />
                            </button>
                          </div>
                          {mediaItems.length > 1 && (
                            <div className="flex items-center justify-between px-1 py-0.5 bg-muted/40 border-t border-border/50">
                              <button
                                type="button"
                                aria-label="Move slide left"
                                disabled={idx === 0}
                                onClick={() => moveSlide(idx, -1)}
                                className="text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
                              >
                                <ArrowLeft className="size-2.5" />
                              </button>
                              <button
                                type="button"
                                aria-label="Move slide right"
                                disabled={idx === mediaItems.length - 1}
                                onClick={() => moveSlide(idx, 1)}
                                className="text-muted-foreground hover:text-foreground disabled:opacity-30 cursor-pointer"
                              >
                                <ArrowRight className="size-2.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      ))}
                      {mediaItems.length < 10 && (
                        <button
                          type="button"
                          onClick={() => {
                            appendPhotosRef.current = true;
                            photoInputRef.current?.click();
                          }}
                          className="shrink-0 w-16 aspect-square rounded-md border-2 border-dashed border-border hover:border-primary/20 flex flex-col items-center justify-center text-[10px] text-muted-foreground hover:text-primary cursor-pointer gap-0.5"
                        >
                          <Plus className="size-4" />
                          <span>Add</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}
                <div className="p-2.5 bg-card border-t border-border flex items-center justify-between text-xs">
                  <div className="min-w-0 pr-2">
                    <p className="font-mono text-[11px] text-foreground font-medium truncate max-w-[220px]">
                      {mediaItems.length > 1 && !isVideo
                        ? `${mediaItems.length} Photos Carousel`
                        : primaryMedia?.name || (isVideo ? "Video Asset" : "Photo Asset")}
                    </p>
                    <p className="text-[10px] text-muted-foreground">
                      {isVideo
                        ? `Video • ${duration !== undefined ? `${duration}s • ` : ""}YouTube & Socials Ready`
                        : mediaItems.length > 1
                          ? `${mediaItems.length} slides • Instagram, Facebook, LinkedIn & WhatsApp`
                          : "Photo • 1080p Standard Format"}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        if (isVideo) videoInputRef.current?.click();
                        else {
                          appendPhotosRef.current = false;
                          photoInputRef.current?.click();
                        }
                      }}
                      className="text-primary hover:underline flex items-center gap-1 font-medium text-[11px] cursor-pointer"
                    >
                      <UploadCloud className="size-3.5" /> Replace
                    </button>
                    <button
                      type="button"
                      onClick={removeFile}
                      className="text-rose-600 dark:text-rose-400 hover:underline flex items-center gap-1 font-medium text-[11px] cursor-pointer"
                    >
                      <X className="size-3.5" /> Remove
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <label
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const files = Array.from(e.dataTransfer.files);
                  if (files.length) void chooseFiles(files, false);
                }}
                className="border-2 border-dashed border-border hover:border-primary/45 rounded-2xl p-6 flex flex-col items-center justify-center cursor-pointer transition-all text-center space-y-2 bg-muted/25 hover:bg-accent/50"
              >
                <div className="size-10 rounded-xl bg-accent border border-primary/20 flex items-center justify-center">
                  <UploadCloud className="size-5 text-primary " />
                </div>
                <div>
                  <p className="text-xs font-semibold text-foreground">Or drag &amp; drop photos (up to 10) or a video here</p>
                  <p className="text-[10px] text-muted-foreground mt-0.5">
                    Images up to 15MB each • Videos up to 150MB (MP4/WebM)
                  </p>
                </div>
                <input
                  type="file"
                  multiple
                  accept="image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm"
                  onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    if (files.length) void chooseFiles(files, false);
                  }}
                  className="sr-only"
                />
              </label>
            )}

            {/* Platform Media Readiness Status Panel */}
            <div className="p-3 rounded-lg border border-border bg-muted/25 space-y-2">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold text-foreground">Platform Media Compatibility:</span>
                <span className="text-[10px] text-muted-foreground font-mono">
                  {mediaPreview
                    ? isVideo
                      ? "Video Mode (YouTube & All Channels)"
                      : mediaItems.length > 1
                        ? `Carousel (${mediaItems.length} photos)`
                        : "Photo Mode (Social Channels)"
                    : "No Media (Text-Only Mode)"}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                {/* LinkedIn */}
                <div className="p-2 rounded-lg border border-border/80 bg-background flex flex-col gap-0.5">
                  <span className="font-semibold text-foreground">LinkedIn</span>
                  <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                    <CheckCircle2 className="size-3 shrink-0" /> {mediaPreview ? (isVideo ? "Video OK" : mediaItems.length > 1 ? `${mediaItems.length} Photos` : "Photo OK") : "Text OK"}
                  </span>
                </div>

                {/* Facebook */}
                <div className="p-2 rounded-lg border border-border/80 bg-background flex flex-col gap-0.5">
                  <span className="font-semibold text-foreground">Facebook</span>
                  <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                    <CheckCircle2 className="size-3 shrink-0" /> {mediaPreview ? (isVideo ? "Video OK" : mediaItems.length > 1 ? `${mediaItems.length} Photos` : "Photo OK") : "Text OK"}
                  </span>
                </div>

                {/* Instagram */}
                <div className="p-2 rounded-lg border border-border/80 bg-background flex flex-col gap-0.5">
                  <span className="font-semibold text-foreground">Instagram</span>
                  {mediaPreview ? (
                    <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="size-3 shrink-0" /> {isVideo ? "Reel OK" : mediaItems.length > 1 ? "Carousel OK" : "Photo OK"}
                    </span>
                  ) : (
                    <span className="font-mono text-[10px] text-amber-700 dark:text-amber-400 flex items-center gap-1">
                      <AlertCircle className="size-3 shrink-0" /> Need media
                    </span>
                  )}
                </div>

                {/* YouTube */}
                <div className={cn(
                  "p-2 rounded-lg border flex flex-col gap-0.5",
                  isVideo
                    ? "border-emerald-300 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20"
                    : mediaPreview
                    ? "border-amber-300 dark:border-amber-900 bg-amber-50/50 dark:bg-amber-950/20"
                    : "border-border/80 bg-background"
                )}>
                  <span className="font-semibold text-foreground">YouTube</span>
                  {isVideo ? (
                    <span className="font-mono text-[10px] text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="size-3 shrink-0" /> Video OK
                    </span>
                  ) : (
                    <span className="font-mono text-[10px] text-amber-700 dark:text-amber-400 flex items-center gap-1">
                      <AlertCircle className="size-3 shrink-0" /> Video only
                    </span>
                  )}
                </div>
              </div>

              {/* YouTube Photo Conversion Action Banner */}
              {selectedPlatforms.includes("youtube") && mediaPreview && !isVideo && (
                <div className="p-2.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 space-y-2 mt-2">
                  <div className="flex items-start gap-2">
                    <AlertCircle className="size-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                    <div className="text-[11px] leading-relaxed">
                      <span className="font-semibold block text-amber-950 dark:text-amber-100">
                        YouTube requires a video file.
                      </span>
                      Static photos cannot be published directly to YouTube. Convert your photo into a 1080p MP4 video with 1 click:
                    </div>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    disabled={isConvertingVideo}
                    onClick={() => void handleConvertToVideo()}
                    className="w-full h-8 text-xs font-semibold gap-1.5 bg-amber-600 hover:bg-amber-700 text-white shadow-xs cursor-pointer"
                  >
                    <Video className="size-3.5" />
                    <span>{isConvertingVideo ? "Converting to 1080p MP4..." : mediaItems.length > 1 ? `Convert ${mediaItems.length} Photos to 1080p MP4 Video for YouTube` : "Convert Photo to 1080p MP4 Video for YouTube"}</span>
                  </Button>
                </div>
              )}

              {/* Photo Formatting Helpers */}
              {mediaPreview && !isVideo && (
                <div className="pt-2 border-t border-border flex items-center justify-between text-[11px]">
                  <span className="text-muted-foreground">Standard 1080p formatting:</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleAutoFormatPhoto("jpeg")}
                      className={cn(
                        "px-2 py-0.5 rounded text-[10px] font-medium border transition-colors cursor-pointer",
                        targetPhotoFormat === "jpeg" ? "bg-primary text-primary-foreground border-primary" : "border-border bg-card text-muted-foreground hover:text-foreground"
                      )}
                    >
                      JPEG 1080p
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleAutoFormatPhoto("png")}
                      className={cn(
                        "px-2 py-0.5 rounded text-[10px] font-medium border transition-colors cursor-pointer",
                        targetPhotoFormat === "png" ? "bg-primary text-primary-foreground border-primary" : "border-border bg-card text-muted-foreground hover:text-foreground"
                      )}
                    >
                      PNG 1080p
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* AI Generation Prompt Bar */}
          <div className="rounded-xl border border-border bg-card p-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-border">
              <h2 className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Sparkles className="size-3.5 text-primary " />
                <span>AI Assistant</span>
              </h2>
              <div className="flex items-center gap-1">
                {(["English", "Tamil", "Tanglish"] as const).map((lang) => (
                  <button
                    key={lang}
                    type="button"
                    onClick={() => setLanguage(lang)}
                    className={cn(
                      "px-2 py-0.5 rounded text-[10px] font-medium transition-colors",
                      language === lang ? "bg-foreground text-background font-semibold" : "text-muted-foreground hover:text-foreground"
                    )}
                  >
                    {lang}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <Input
                placeholder="Topic, angle, or core message (e.g. New feature launch, founder lesson)..."
                value={topicPrompt}
                onChange={(e) => setTopicPrompt(e.target.value)}
                className="text-xs rounded-lg h-9"
              />

              <div className="flex flex-wrap items-center gap-1.5">
                {RATHINAM_PROMPT_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => {
                      setTopicPrompt(tpl.prompt);
                      updateCurrentTitle(tpl.title);
                      toast.info(`Loaded ${tpl.label} prompt`);
                    }}
                    className="rounded-md border border-primary/20 bg-accent/60 hover:bg-accent px-2 py-0.5 text-[10px] font-medium text-accent-foreground transition-colors"
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>

              <label className="flex items-center gap-2 text-[11px] text-foreground cursor-pointer select-none pt-0.5">
                <input
                  type="checkbox"
                  checked={autoIncludeRathinamTags}
                  onChange={(e) => toggleAutoRathinamTags(e.target.checked)}
                  className="rounded border-border text-primary focus:ring-primary"
                />
                <span>Auto-include <span className="font-mono text-primary ">#RathinamTechnicalCampus</span> hashtags</span>
              </label>

              <div className="text-xs">
                <div className="space-y-1">
                  <label className="text-[10px] font-medium text-muted-foreground">Tone</label>
                  <select
                    value={tone}
                    onChange={(e) => setTone(e.target.value as SupportedTone)}
                    className="w-full rounded-md border border-border bg-background p-1.5 text-xs text-foreground"
                  >
                    {["Professional", "Friendly", "Viral-style", "Motivational", "Educational", "Marketing"].map((t) => (
                      <option key={t}>{t}</option>
                    ))}
                  </select>
                </div>
              </div>

              <Button
                type="button"
                variant="stitch"
                onClick={() => void handleGenerateAI()}
                disabled={isGenerating}
                className="w-full text-xs font-semibold gap-1.5 h-10 rounded-xl btn-gradient"
              >
                <Sparkles className={cn("size-3.5", isGenerating && "animate-spin")} />
                <span>{isGenerating ? "Generating..." : "Generate Captions & Titles"}</span>
              </Button>
            </div>
          </div>

          {/* Caption & Hashtags Editor */}
          <div className="saas-card p-4 space-y-3.5">
            {/* Channel Tabs */}
            <div className="flex items-center justify-between border-b border-border pb-2.5">
              <div className="flex items-center gap-1 overflow-x-auto custom-scrollbar">
                {selectedPlatforms.map((p) => {
                  const isActive = activeTab === p;
                  return (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setActiveTab(p)}
                      className={cn(
                        "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium capitalize transition-colors shrink-0",
                        isActive
                          ? "bg-accent text-accent-foreground font-semibold"
                          : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                      )}
                    >
                      <PlatformIcon platform={p} className="size-3.5" />
                      <span>{p}</span>
                    </button>
                  );
                })}
              </div>

              <span className="text-[11px] font-mono text-muted-foreground shrink-0">
                {currentContent.caption.length}/{currentPlatformMeta.maxChars}
              </span>
            </div>

            {/* Title Input */}
            <div className="space-y-1">
              <label className="text-[11px] font-medium text-foreground">
                {activeTab === "youtube" ? "Video Title (Required for YouTube)" : "Post Headline (Optional)"}
              </label>
              <Input
                placeholder={activeTab === "youtube" ? "E.g. How to Automate Social Media Publishing" : "Catchy headline"}
                value={currentContent.title || ""}
                onChange={(e) => updateCurrentTitle(e.target.value)}
                maxLength={100}
                className="text-xs rounded-lg h-8"
              />
            </div>

            {/* YouTube Privacy Selector */}
            {activeTab === "youtube" && (
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-foreground flex items-center justify-between">
                  <span>Video Privacy</span>
                  <span className="text-[10px] text-muted-foreground">Unlisted recommended for test apps</span>
                </label>
                <select
                  value={platformContents.youtube.youtubePrivacy || "public"}
                  onChange={(e) =>
                    setPlatformContents((prev) => ({
                      ...prev,
                      youtube: {
                        ...prev.youtube,
                        youtubePrivacy: e.target.value as "public" | "unlisted" | "private",
                      },
                    }))
                  }
                  className="w-full text-xs rounded-lg h-8 bg-background border border-border px-2.5 text-foreground"
                >
                  <option value="public">Public (Everyone can search & view)</option>
                  <option value="unlisted">Unlisted (Anyone with link can view - Best for test apps)</option>
                  <option value="private">Private (Only you can view in YouTube Studio)</option>
                </select>
              </div>
            )}

            {/* Caption Textarea */}
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-medium text-foreground">
                  {activeTab === "youtube" ? "Video Description" : activeTab === "linkedin" ? "LinkedIn caption" : "Caption"}
                </label>
                <button
                  type="button"
                  onClick={() => setShowMentionBar(!showMentionBar)}
                  className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1"
                >
                  <AtSign className="size-3" />
                  <span>Mention</span>
                </button>
              </div>

              {/* Quick Mention Input */}
              {showMentionBar && (
                <div className="flex items-center gap-2 p-2 rounded-lg border border-border bg-muted/30">
                  <Input
                    placeholder="Enter handle (e.g. vercel)..."
                    value={mentionInput}
                    onChange={(e) => setMentionInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        handleAddMention(mentionInput);
                      }
                    }}
                    className="h-7 text-xs rounded-md"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => handleAddMention(mentionInput)}
                    className="h-7 text-[10px] px-2.5 rounded-md"
                  >
                    Add
                  </Button>
                </div>
              )}

              <Textarea
                placeholder="Write your post caption..."
                rows={5}
                value={currentContent.caption}
                onChange={(e) => updateCurrentCaption(e.target.value)}
                className="text-xs rounded-lg resize-none font-sans leading-relaxed"
              />

              {/* Quick Emoji Toolbar */}
              <div className="flex items-center gap-1 pt-1 overflow-x-auto custom-scrollbar">
                <Smile className="size-3 text-muted-foreground shrink-0 mr-1" />
                {QUICK_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => handleInsertEmoji(emoji)}
                    className="size-6 rounded hover:bg-muted/80 flex items-center justify-center text-xs transition-colors shrink-0"
                    title={`Insert ${emoji}`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>

              {/* AI Alternatives & Rationale */}
              {(Boolean(currentContent.alternatives?.length) || Boolean(currentContent.rationale)) && (
                <div className="rounded-lg border border-border/80 bg-muted/20 p-2.5 space-y-2 mt-2">
                  {currentContent.rationale && (
                    <p className="text-[11px] text-muted-foreground leading-relaxed">
                      <span className="font-semibold text-foreground">AI Angle:</span> {currentContent.rationale}
                    </p>
                  )}
                  {currentContent.alternatives && currentContent.alternatives.length > 0 && (
                    <div className="space-y-1.5">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-primary block">
                        Alternative AI Captions (click to apply)
                      </span>
                      <div className="space-y-1">
                        {currentContent.alternatives.map((alt, idx) => (
                          <button
                            key={idx}
                            type="button"
                            onClick={() => {
                              updateCurrentCaption(alt);
                              toast.success(`Applied Alternative #${idx + 1} for ${activeTab}`);
                            }}
                            className="w-full text-left rounded-md border border-border bg-background hover:border-primary/40 hover:bg-accent/60 px-2.5 py-1.5 text-[11px] text-foreground line-clamp-2 transition-colors"
                          >
                            <span className="font-mono text-[10px] text-primary mr-1.5">
                              #{idx + 1}
                            </span>
                            {alt}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Platform-Specific SEO: YouTube Search Keywords or Image Alt Text */}
            {activeTab === "youtube" && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px]">
                  <label className="font-medium text-foreground">YouTube Search Keywords</label>
                  <button
                    type="button"
                    onClick={() => {
                      const campusKeywords = ["Rathinam Technical Campus", "RTC Coimbatore", "Coimbatore Engineering", "Campus Life"];
                      const existing = currentContent.keywords || [];
                      const merged = Array.from(new Set([...existing, ...campusKeywords])).slice(0, 15);
                      setPlatformContents((prev) => ({
                        ...prev,
                        youtube: { ...prev.youtube, keywords: merged },
                      }));
                      toast.success("Added Rathinam Technical Campus YouTube keywords");
                    }}
                    className="text-[10px] text-primary hover:underline font-medium"
                  >
                    + Add RTC Keywords
                  </button>
                </div>
                <Input
                  placeholder="Rathinam Technical Campus, RTC Coimbatore, engineering..."
                  value={(currentContent.keywords || []).join(", ")}
                  onChange={(e) => {
                    const list = e.target.value
                      .split(",")
                      .map((item) => item.trim())
                      .filter(Boolean)
                      .slice(0, 15);
                    setPlatformContents((prev) => ({
                      ...prev,
                      youtube: { ...prev.youtube, keywords: list },
                    }));
                  }}
                  className="text-xs rounded-lg h-8"
                />
              </div>
            )}

            {(activeTab === "instagram" || activeTab === "linkedin") && mediaItems.length > 0 && !isVideo && (
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-foreground">
                  Image Alt Text (Accessibility &amp; Search)
                </label>
                <Input
                  placeholder="Describe what appears in the photo(s) for screen readers..."
                  value={currentContent.alt_text || ""}
                  maxLength={1000}
                  onChange={(e) =>
                    setPlatformContents((prev) => ({
                      ...prev,
                      [activeTab]: { ...prev[activeTab], alt_text: e.target.value },
                    }))
                  }
                  className="text-xs rounded-lg h-8"
                />
              </div>
            )}

            {/* Hashtags Input & Rathinam Technical Campus Tag Packs */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <label className="text-[11px] font-medium text-foreground">
                  Hashtags ({parseHashtagList(currentContent.hashtags || "").length}/30)
                </label>
                <div className="flex items-center gap-2 text-[10px]">
                  <button
                    type="button"
                    onClick={() => {
                      const activeTags = currentContent.hashtags || "";
                      setPlatformContents((prev) => {
                        const updated = { ...prev };
                        for (const p of selectedPlatforms) {
                          updated[p] = { ...updated[p], hashtags: activeTags };
                        }
                        return updated;
                      });
                      toast.success(`Applied ${activeTab} hashtags to all ${selectedPlatforms.length} selected channels`);
                    }}
                    className="text-primary hover:underline font-medium"
                  >
                    Apply to All Channels
                  </button>
                  {currentContent.hashtags && (
                    <button
                      type="button"
                      onClick={() => updateCurrentHashtags("")}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <Input
                placeholder="#RathinamTechnicalCampus #RTC #Coimbatore"
                value={currentContent.hashtags || ""}
                onChange={(e) => updateCurrentHashtags(e.target.value)}
                className="text-xs rounded-lg h-8 font-mono"
              />

              <div className="rounded-lg border border-border/80 bg-muted/20 p-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-primary ">
                    Rathinam Technical Campus Packs
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowAllRathinamChips((v) => !v)}
                    className="text-[10px] text-muted-foreground hover:text-foreground underline"
                  >
                    {showAllRathinamChips ? "Compact view" : `Browse all ${ALL_RATHINAM_HASHTAGS.length} tags`}
                  </button>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {RATHINAM_HASHTAG_PACKS.map((pack) => (
                    <button
                      key={pack.id}
                      type="button"
                      onClick={() => {
                        updateCurrentHashtags(mergeHashtags(currentContent.hashtags || "", pack.tags, 30, true));
                        toast.success(`Added ${pack.label} hashtags`);
                      }}
                      title={pack.description}
                      className="rounded-md border border-primary/25 bg-background hover:bg-accent px-2 py-1 text-[10px] font-semibold text-foreground transition-colors"
                    >
                      + {pack.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      updateCurrentHashtags(
                        mergeHashtags(currentContent.hashtags || "", ALL_RATHINAM_HASHTAGS, 30, true)
                      );
                      toast.success("Added all Rathinam Technical Campus hashtags!");
                    }}
                    className="rounded-md bg-primary hover:brightness-110 px-2.5 py-1 text-[10px] font-semibold text-primary-foreground transition-all"
                  >
                    + Add All #RathinamTechnicalCampus
                  </button>
                </div>

                <div className="flex flex-wrap gap-1 pt-0.5">
                  {(showAllRathinamChips ? ALL_RATHINAM_HASHTAGS : RATHINAM_HASHTAG_PACKS[0].tags).map((tag) => {
                    const active = parseHashtagList(currentContent.hashtags || "").some(
                      (t) => t.toLowerCase() === tag.toLowerCase()
                    );
                    return (
                      <button
                        key={tag}
                        type="button"
                        onClick={() => updateCurrentHashtags(toggleHashtag(currentContent.hashtags || "", tag, 30))}
                        className={cn(
                          "rounded px-1.5 py-0.5 text-[10px] font-mono transition-colors border",
                          active
                            ? "border-primary bg-accent text-accent-foreground font-semibold"
                            : "border-border bg-background text-muted-foreground hover:text-foreground"
                        )}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>

          {/* Mobile Navigation Buttons */}
          <div className="xl:hidden flex items-center gap-2 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => setMobileStep(1)}
              className="flex-1 h-9 text-xs font-medium gap-1"
            >
              <ChevronLeft className="size-4" />
              <span>Back</span>
            </Button>
            <Button
              type="button"
              variant="stitch"
              onClick={() => setMobileStep(3)}
              className="flex-1 h-9 text-xs font-medium gap-1 bg-primary hover:brightness-110 text-primary-foreground"
            >
              <span>Preview Post</span>
              <ChevronRight className="size-4" />
            </Button>
          </div>
        </div>

        {/* ======================================================== */}
        {/* COLUMN 3: Live Post Mockup & Actions (4 cols / 30%)     */}
        {/* ======================================================== */}
        <div className={cn("xl:col-span-4 space-y-4 xl:sticky xl:top-20", mobileStep !== 3 && "hidden xl:block")}>
          {/* Live Preview Box */}
          <div className="rounded-xl border border-border bg-card p-4 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-border">
              <h2 className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                <Eye className="size-3.5 text-muted-foreground" />
                <span>Live Preview</span>
              </h2>
              <span className="text-[10px] text-muted-foreground uppercase font-mono">
                {activeTab} Feed
              </span>
            </div>

            {/* Channel Mockup Tab Chips */}
            <div className="flex items-center gap-1 overflow-x-auto pb-1 custom-scrollbar">
              {selectedPlatforms.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setActiveTab(p)}
                  className={cn(
                    "px-2.5 py-1 rounded-md text-[11px] font-medium capitalize flex items-center gap-1.5 border transition-colors shrink-0",
                    activeTab === p
                      ? "border-primary/50 bg-accent text-accent-foreground font-semibold"
                      : "border-border text-muted-foreground hover:bg-muted/40"
                  )}
                >
                  <PlatformIcon platform={p} className="size-3" />
                  <span>{p}</span>
                </button>
              ))}
            </div>

            {/* Embedded Realistic Social Preview */}
            <div className="max-h-[480px] overflow-y-auto custom-scrollbar pr-1">
              <SocialMediaLivePreview
                platform={activeTab}
                caption={currentContent.caption}
                hashtags={currentContent.hashtags}
                title={currentContent.title}
                mediaUrl={mediaPreview}
                mediaUrls={mediaUrls}
                isVideo={isVideo}
                authorName={previewAccount?.account_name || brandOrgName || "SocialSync Creator"}
                authorHandle={previewAccount?.account_handle || "socialsync_ai"}
                authorAvatar={previewAccount?.avatar_url}
              />
            </div>
          </div>

          {/* Action Buttons */}
          <div className="rounded-xl border border-border bg-card p-3.5 space-y-2">
            {selectedPlatforms.includes("whatsapp") && (
              <label className="block space-y-1.5 text-sm font-medium">
                WhatsApp recipient
                <input type="tel" className="w-full rounded-xl border border-border bg-background px-3 py-2"
                  aria-label="WhatsApp recipient" placeholder="+91 98765 43210" value={whatsappRecipient} onChange={(event) => setWhatsappRecipient(event.target.value)} />
              </label>
            )}
            <Button
              type="button"
              variant="stitch"
              disabled={isPublishing || isGenerating}
              onClick={() => void handleSubmit(false)}
              className="w-full h-10 text-xs font-semibold gap-1.5 rounded-lg bg-primary hover:brightness-110 text-primary-foreground shadow-xs"
            >
              <Send className="size-3.5" />
              <span>
                {isPublishing
                  ? "Publishing..."
                  : review
                  ? "Send for approval"
                  : isScheduled
                  ? "Schedule Post"
                  : "Publish Now"}
              </span>
            </Button>

            {!isScheduled && !review && !selectedPlatforms.includes("whatsapp") && (
              <Button type="button" variant="outline" className="w-full" disabled={isPublishing || isGenerating}
                onClick={() => void handleSubmit(false, true)}>
                Add to queue
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              disabled={isPublishing || isGenerating}
              onClick={() => void handleSubmit(true)}
              className="w-full h-8 text-xs font-medium gap-1.5 rounded-lg border-border"
            >
              <Save className="size-3.5 text-muted-foreground" />
              <span>Save as Draft</span>
            </Button>
          </div>

          {/* Mobile Back Button */}
          <div className="xl:hidden pt-1">
            <Button
              type="button"
              variant="outline"
              onClick={() => setMobileStep(2)}
              className="w-full h-9 text-xs font-medium gap-1"
            >
              <ChevronLeft className="size-4" />
              <span>Back to Content</span>
            </Button>
          </div>
        </div>

      </div>
    </div>
  );
}
