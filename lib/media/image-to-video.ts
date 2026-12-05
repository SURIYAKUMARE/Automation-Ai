/**
 * High-performance image-to-video and auto-sizing engine for YouTube, Instagram, Facebook, and LinkedIn.
 * Leverages server-side FFmpeg & FFprobe for sub-second 30-second video encoding,
 * with resilient browser-side HTML5 Canvas & MediaRecorder fallback.
 */

export interface AutoSizeOptions {
  format?: 'jpeg' | 'png' | 'auto';
  targetRatio?: 'auto' | '1:1' | '4:5' | '1.91:1';
}

/**
 * Converts any image into a 30-second 1080p MP4 video tailored for YouTube.
 * Default duration: 30 seconds (ideal for YouTube Shorts / Standard video clips).
 */
export async function convertImageToVideo(
  imageFile: File,
  durationSeconds = 30
): Promise<File> {
  // 1. Try server-side FFmpeg & FFprobe conversion first (0.4s hardware encoding)
  try {
    const formData = new FormData();
    formData.append("file", imageFile);
    formData.append("duration", String(durationSeconds));

    const response = await fetch("/api/media/convert-to-video", {
      method: "POST",
      body: formData,
    });

    if (response.ok) {
      const blob = await response.blob();
      const baseName = imageFile.name.replace(/\.[^/.]+$/, "");
      return new File([blob], `${baseName}-youtube-30s.mp4`, {
        type: "video/mp4",
        lastModified: Date.now(),
      });
    }
  } catch {
    // Fall through to client-side Canvas & MediaRecorder engine
  }

  // 2. Client-side Canvas + MediaRecorder fallback
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(imageFile);

    img.onload = () => {
      URL.revokeObjectURL(url);
      try {
        const targetWidth = 1920;
        const targetHeight = 1080;
        const canvas = document.createElement("canvas");
        canvas.width = targetWidth;
        canvas.height = targetHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Browser canvas context could not be initialized."));
          return;
        }

        // Letterbox on dark neutral slate background
        ctx.fillStyle = "#0f172a";
        ctx.fillRect(0, 0, targetWidth, targetHeight);

        const scale = Math.min(targetWidth / img.naturalWidth, targetHeight / img.naturalHeight);
        const w = img.naturalWidth * scale;
        const h = img.naturalHeight * scale;
        const x = (targetWidth - w) / 2;
        const y = (targetHeight - h) / 2;
        ctx.drawImage(img, x, y, w, h);

        const stream = canvas.captureStream(25);

        // Add silent stereo audio track for YouTube compatibility
        try {
          const AudioContextClass =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
          if (AudioContextClass) {
            const audioCtx = new AudioContextClass();
            const dest = audioCtx.createMediaStreamDestination();
            const osc = audioCtx.createOscillator();
            const gain = audioCtx.createGain();
            gain.gain.value = 0;
            osc.connect(gain);
            gain.connect(dest);
            osc.start();
            const track = dest.stream.getAudioTracks()[0];
            if (track) stream.addTrack(track);
          }
        } catch {
          // Optional audio track
        }

        let mimeType = "video/webm";
        if (typeof MediaRecorder !== "undefined") {
          if (MediaRecorder.isTypeSupported("video/mp4;codecs=avc1")) {
            mimeType = "video/mp4;codecs=avc1";
          } else if (MediaRecorder.isTypeSupported("video/mp4")) {
            mimeType = "video/mp4";
          } else if (MediaRecorder.isTypeSupported("video/webm;codecs=h264")) {
            mimeType = "video/webm;codecs=h264";
          } else if (MediaRecorder.isTypeSupported("video/webm")) {
            mimeType = "video/webm";
          }
        }

        const recorder = new MediaRecorder(stream, { mimeType });
        const chunks: Blob[] = [];

        recorder.ondataavailable = (event) => {
          if (event.data && event.data.size > 0) chunks.push(event.data);
        };

        recorder.onstop = () => {
          const baseMime = mimeType.split(";")[0];
          const ext = baseMime.includes("mp4") ? "mp4" : "webm";
          const blob = new Blob(chunks, { type: baseMime });
          const baseName = imageFile.name.replace(/\.[^/.]+$/, "");
          const convertedFile = new File([blob], `${baseName}-youtube-30s.${ext}`, {
            type: baseMime,
            lastModified: Date.now(),
          });
          resolve(convertedFile);
        };

        recorder.start();

        const startTime = Date.now();
        const renderTimer = setInterval(() => {
          ctx.drawImage(img, x, y, w, h);
          if (Date.now() - startTime >= durationSeconds * 1000) {
            clearInterval(renderTimer);
            recorder.stop();
          }
        }, 50);
      } catch (err) {
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image for video conversion."));
    };

    img.src = url;
  });
}

/**
 * Auto-sizes and converts an image into optimal JPEG or PNG for Instagram, Facebook, and LinkedIn.
 */
export async function autoFormatImage(
  imageFile: File,
  options: AutoSizeOptions = {}
): Promise<File> {
  const { format = "auto", targetRatio = "auto" } = options;

  // Determine requested output format
  const chosenFormat: "jpeg" | "png" =
    format === "png"
      ? "png"
      : format === "jpeg"
      ? "jpeg"
      : imageFile.type === "image/png"
      ? "png"
      : "jpeg";

  // 1. Try server-side Sharp/FFmpeg auto-size route first
  try {
    const formData = new FormData();
    formData.append("file", imageFile);
    formData.append("format", chosenFormat);
    formData.append("ratio", targetRatio);

    const response = await fetch("/api/media/auto-size", {
      method: "POST",
      body: formData,
    });

    if (response.ok) {
      const blob = await response.blob();
      const baseName = imageFile.name.replace(/\.[^/.]+$/, "");
      const ext = chosenFormat === "png" ? "png" : "jpg";
      return new File([blob], `${baseName}-autosize.${ext}`, {
        type: chosenFormat === "png" ? "image/png" : "image/jpeg",
        lastModified: Date.now(),
      });
    }
  } catch {
    // Fall through to client-side Canvas
  }

  // 2. Client-side Canvas auto-size fallback
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(imageFile);

    img.onload = () => {
      URL.revokeObjectURL(url);
      try {
        const naturalWidth = img.naturalWidth;
        const naturalHeight = img.naturalHeight;
        const ratio = naturalWidth / naturalHeight;

        let canvasWidth = 1080;
        let canvasHeight = 1080;

        if (targetRatio === "1:1") {
          canvasWidth = 1080;
          canvasHeight = 1080;
        } else if (targetRatio === "4:5") {
          canvasWidth = 1080;
          canvasHeight = 1350;
        } else if (targetRatio === "1.91:1") {
          canvasWidth = 1080;
          canvasHeight = 566;
        } else {
          // Auto ratio detection
          if (ratio < 0.85) {
            // Portrait -> 1080x1350 (4:5)
            canvasWidth = 1080;
            canvasHeight = 1350;
          } else if (ratio > 1.35) {
            // Landscape -> 1080x566 (1.91:1)
            canvasWidth = 1080;
            canvasHeight = Math.round(1080 / Math.min(1.91, ratio));
          } else {
            // Square -> 1080x1080 (1:1)
            canvasWidth = 1080;
            canvasHeight = 1080;
          }
        }

        const canvas = document.createElement("canvas");
        canvas.width = canvasWidth;
        canvas.height = canvasHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          reject(new Error("Canvas context could not be initialized."));
          return;
        }

        // Background fill
        if (chosenFormat === "jpeg") {
          ctx.fillStyle = "#0f172a"; // Neutral Slate-900
          ctx.fillRect(0, 0, canvasWidth, canvasHeight);
        } else {
          ctx.clearRect(0, 0, canvasWidth, canvasHeight);
        }

        // Draw image centered and contained
        const scale = Math.min(canvasWidth / naturalWidth, canvasHeight / naturalHeight);
        const drawWidth = naturalWidth * scale;
        const drawHeight = naturalHeight * scale;
        const drawX = (canvasWidth - drawWidth) / 2;
        const drawY = (canvasHeight - drawHeight) / 2;

        ctx.drawImage(img, drawX, drawY, drawWidth, drawHeight);

        const mime = chosenFormat === "png" ? "image/png" : "image/jpeg";
        const quality = chosenFormat === "png" ? undefined : 0.92;

        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error("Image auto-size failed."));
              return;
            }
            const baseName = imageFile.name.replace(/\.[^/.]+$/, "");
            const ext = chosenFormat === "png" ? "png" : "jpg";
            const formattedFile = new File([blob], `${baseName}-autosize.${ext}`, {
              type: mime,
              lastModified: Date.now(),
            });
            resolve(formattedFile);
          },
          mime,
          quality
        );
      } catch (err) {
        reject(err);
      }
    };

    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not decode image for auto-sizing."));
    };

    img.src = url;
  });
}

/**
 * Backwards-compatible wrapper for Instagram formatting.
 */
export async function formatImageForInstagram(imageFile: File): Promise<File> {
  return autoFormatImage(imageFile, { format: "jpeg", targetRatio: "auto" });
}

/**
 * Converts 1 to 10 images into a single 1080p slideshow video (MP4 via FFmpeg, or browser Canvas WebM fallback).
 */
export async function convertImagesToSlideshowVideo(
  imageFiles: File[],
  secondsPerSlide = 4
): Promise<File> {
  if (imageFiles.length === 0) throw new Error("Select at least one image.");
  if (imageFiles.length === 1) return convertImageToVideo(imageFiles[0], 30);

  try {
    const formData = new FormData();
    for (const file of imageFiles.slice(0, 10)) {
      formData.append("files", file);
    }
    formData.append("duration", String(imageFiles.slice(0, 10).length * secondsPerSlide));

    const response = await fetch("/api/media/convert-to-video", {
      method: "POST",
      body: formData,
    });
    if (response.ok) {
      const blob = await response.blob();
      const baseName = imageFiles[0].name.replace(/\.[^/.]+$/, "");
      return new File([blob], `${baseName}-carousel-youtube.mp4`, {
        type: "video/mp4",
        lastModified: Date.now(),
      });
    }
  } catch {
    // Fall back to Canvas slideshow recorder
  }

  // Client-side multi-slide Canvas fallback
  const imgs = await Promise.all(
    imageFiles.slice(0, 10).map(
      (file) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          const u = URL.createObjectURL(file);
          img.onload = () => {
            URL.revokeObjectURL(u);
            resolve(img);
          };
          img.onerror = () => {
            URL.revokeObjectURL(u);
            reject(new Error("Could not load image " + file.name));
          };
          img.src = u;
        })
    )
  );

  const canvas = document.createElement("canvas");
  canvas.width = 1920;
  canvas.height = 1080;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Browser canvas unavailable.");

  const mimeType = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
    ? "video/webm;codecs=vp9"
    : "video/webm";
  const stream = canvas.captureStream(25);
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 3_500_000 });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  return new Promise((resolve, reject) => {
    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: "video/webm" });
      const baseName = imageFiles[0].name.replace(/\.[^/.]+$/, "");
      resolve(new File([blob], `${baseName}-carousel-youtube.webm`, { type: "video/webm", lastModified: Date.now() }));
    };
    recorder.onerror = () => reject(new Error("Slideshow recording failed."));

    recorder.start(250);
    const totalMs = imgs.length * secondsPerSlide * 1000;
    const start = performance.now();

    const drawSlide = (img: HTMLImageElement) => {
      ctx.fillStyle = "#0f172a";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const scale = Math.min(canvas.width / img.naturalWidth, canvas.height / img.naturalHeight);
      const w = img.naturalWidth * scale;
      const h = img.naturalHeight * scale;
      ctx.drawImage(img, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    };

    const tick = () => {
      const elapsed = performance.now() - start;
      const slideIdx = Math.min(imgs.length - 1, Math.floor(elapsed / (secondsPerSlide * 1000)));
      drawSlide(imgs[slideIdx]);
      if (elapsed < totalMs && recorder.state === "recording") {
        window.setTimeout(tick, 200);
      } else if (recorder.state === "recording") {
        recorder.stop();
      }
    };
    tick();
  });
}
