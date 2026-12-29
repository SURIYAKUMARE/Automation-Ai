export interface AttachedWhatsAppMedia {
  id: string;
  fileName: string;
  mimeType: string;
  mediaType: "image" | "video";
  fileSize: number;
  previewUrl: string | null;
}

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const VIDEO_TYPES = new Set(["video/mp4", "video/quicktime", "video/webm"]);

export const WHATSAPP_MEDIA_ACCEPT =
  "image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm";

export const MAX_WHATSAPP_ATTACHMENTS = 10;

export function inferMediaMimeType(file: File): string {
  const raw = (file.type || "").split(";")[0].trim().toLowerCase();
  if (IMAGE_TYPES.has(raw) || VIDEO_TYPES.has(raw)) return raw;

  const ext = file.name.split(".").pop()?.toLowerCase();
  if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "mp4") return "video/mp4";
  if (ext === "mov") return "video/quicktime";
  if (ext === "webm") return "video/webm";
  return raw;
}

export function validateWhatsAppMediaFile(file: File): { mimeType: string; mediaType: "image" | "video" } {
  const mimeType = inferMediaMimeType(file);
  const isImage = IMAGE_TYPES.has(mimeType);
  const isVideo = VIDEO_TYPES.has(mimeType);

  if (!isImage && !isVideo) {
    throw new Error("Unsupported file type. Choose JPEG, PNG, WebP photos or MP4, MOV, WebM videos.");
  }

  const maxBytes = (isImage ? 15 : 150) * 1024 * 1024;
  if (!file.size || file.size > maxBytes) {
    throw new Error(
      isImage
        ? "Photos must be under 15 MB."
        : "Videos must be under 150 MB."
    );
  }

  return { mimeType, mediaType: isVideo ? "video" : "image" };
}

async function measureMediaFile(
  file: File,
  mediaType: "image" | "video"
): Promise<{ width?: number; height?: number; duration?: number }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    return await new Promise((resolve) => {
      const timer = window.setTimeout(() => resolve({}), 2500);
      const finish = (meta: { width?: number; height?: number; duration?: number }) => {
        window.clearTimeout(timer);
        resolve(meta);
      };

      if (mediaType === "video") {
        const video = document.createElement("video");
        video.preload = "metadata";
        video.onloadedmetadata = () => {
          finish({
            width: video.videoWidth || undefined,
            height: video.videoHeight || undefined,
            duration: Number.isFinite(video.duration) ? Math.round(video.duration) : undefined,
          });
        };
        video.onerror = () => finish({});
        video.src = objectUrl;
      } else {
        const img = new Image();
        img.onload = () => finish({ width: img.naturalWidth || undefined, height: img.naturalHeight || undefined });
        img.onerror = () => finish({});
        img.src = objectUrl;
      }
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function xhrUpload(
  url: string,
  method: "PUT" | "POST",
  body: File | FormData,
  contentType?: string,
  onProgress?: (percent: number) => void
): Promise<{ status: number; responseText: string }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    if (contentType) xhr.setRequestHeader("Content-Type", contentType);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)));
      }
    };
    xhr.onload = () => resolve({ status: xhr.status, responseText: xhr.responseText });
    xhr.onerror = () => reject(new Error("Network error while uploading media."));
    xhr.send(body);
  });
}

/**
 * Uploads a photo or video to the workspace media bucket using direct signed upload
 * first (supports large videos up to 150 MB), falling back to /api/media/upload.
 */
export async function uploadWhatsAppMediaFile(
  file: File,
  onProgress?: (percent: number) => void
): Promise<AttachedWhatsAppMedia> {
  const { mimeType, mediaType } = validateWhatsAppMediaFile(file);
  const meta = await measureMediaFile(file, mediaType);

  // Primary path: direct upload to Supabase Storage via /api/media/direct-upload
  try {
    const initRes = await fetch("/api/media/direct-upload", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: file.name,
        fileType: mimeType,
        fileSize: file.size,
      }),
    });
    const initData = await initRes.json().catch(() => null);
    if (initRes.ok && initData?.signedUrl && initData?.path) {
      const putRes = await xhrUpload(initData.signedUrl, "PUT", file, initData.fileType || mimeType, onProgress);
      if (putRes.status >= 200 && putRes.status < 300) {
        const completeRes = await fetch("/api/media/direct-upload", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            path: initData.path,
            fileName: file.name,
            fileType: initData.fileType || mimeType,
            fileSize: file.size,
            width: meta.width,
            height: meta.height,
            duration: meta.duration,
          }),
        });
        const completeData = await completeRes.json().catch(() => null);
        if (completeRes.ok && completeData?.asset?.id) {
          onProgress?.(100);
          return {
            id: completeData.asset.id,
            fileName: completeData.asset.file_name || file.name,
            mimeType: completeData.asset.mime_type || mimeType,
            mediaType,
            fileSize: Number(completeData.asset.file_size) || file.size,
            previewUrl: completeData.previewUrl ?? null,
          };
        }
      }
    }
  } catch {
    // Fall back to multipart upload below
  }

  // Fallback path: multipart POST /api/media/upload
  const form = new FormData();
  form.set("file", file);
  const uploadRes = await xhrUpload("/api/media/upload", "POST", form, undefined, onProgress);
  const parsed = (() => {
    try {
      return JSON.parse(uploadRes.responseText);
    } catch {
      return null;
    }
  })();

  if (uploadRes.status < 200 || uploadRes.status >= 300 || !parsed?.asset?.id) {
    throw new Error(parsed?.error || "Could not upload media file.");
  }

  onProgress?.(100);
  return {
    id: parsed.asset.id,
    fileName: parsed.asset.file_name || file.name,
    mimeType: parsed.asset.mime_type || mimeType,
    mediaType,
    fileSize: Number(parsed.asset.file_size) || file.size,
    previewUrl: parsed.previewUrl ?? parsed.thumbnailUrl ?? null,
  };
}

export function formatFileSize(bytes: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
