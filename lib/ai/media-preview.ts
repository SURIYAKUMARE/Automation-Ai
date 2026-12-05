const photoBudget = 900_000;
const frameBudget = 250_000;
const samplePoints = [0.15, 0.5, 0.85];

function makeImagePreview(source: CanvasImageSource, width: number, height: number, size: number, budget: number) {
  if (!width || !height) throw new Error('The selected file has no readable image');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The browser could not prepare the media');
  for (let maxSize = size; maxSize >= 320; maxSize = Math.floor(maxSize * 0.75)) {
    const scale = Math.min(1, maxSize / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL('image/jpeg', 0.88);
    if (image.length <= budget && image.startsWith('data:image/jpeg;')) return image;
  }
  throw new Error('This media could not be converted to a readable preview');
}

function waitForVideo(video: HTMLVideoElement, event: 'loadeddata' | 'seeked', start: () => void) {
  return new Promise<void>((resolve, reject) => {
    let resolved = false;
    function finish(error?: Error) {
      if (resolved) return;
      resolved = true;
      window.clearTimeout(timeout);
      video.removeEventListener(event, onReady);
      video.removeEventListener('error', onError);
      if (error) reject(error);
      else resolve();
    }
    const onReady = () => finish();
    const onError = () => finish(new Error('The browser cannot read this video. Try an MP4 or WebM export.'));
    const timeout = window.setTimeout(() => finish(new Error('The browser timed out while reading the video')), 6000);
    video.addEventListener(event, onReady);
    video.addEventListener('error', onError);
    try {
      start();
      if (event === 'loadeddata' && video.readyState >= 2) {
        finish();
      }
    } catch { onError(); }
  });
}

export async function prepareMediaPreview(file: Blob, isVideo = file.type.startsWith('video/')) {
  const url = URL.createObjectURL(file);
  let video: HTMLVideoElement | undefined;
  try {
    if (!isVideo) {
      try {
        const image = new Image();
        image.src = url;
        await image.decode();
        return { mediaBase64: makeImagePreview(image, image.naturalWidth, image.naturalHeight, 2400, photoBudget), mimeType: 'image/jpeg', isMediaVideo: false };
      } catch (err) {
        console.warn('Could not decode photo preview in browser, falling back to context:', err);
        return { mimeType: 'image/jpeg', isMediaVideo: false };
      }
    }

    try {
      const clip = document.createElement('video');
      video = clip;
      clip.preload = 'auto';
      clip.muted = true;
      clip.playsInline = true;
      await waitForVideo(clip, 'loadeddata', () => { clip.src = url; });
      // Some recorded WebM files omit duration in the container header.
      if (!Number.isFinite(clip.duration)) {
        await waitForVideo(clip, 'seeked', () => { clip.currentTime = 1e10; }).catch(() => {});
      }
      const duration = Number.isFinite(clip.duration) ? clip.duration : clip.currentTime;
      const frames: string[] = [];
      if (duration > 0) {
        for (const point of samplePoints) {
          try {
            const time = duration * point;
            if (Math.abs(clip.currentTime - time) > 0.001) {
              await waitForVideo(clip, 'seeked', () => { clip.currentTime = time; });
            }
            frames.push(makeImagePreview(clip, clip.videoWidth, clip.videoHeight, 720, frameBudget));
          } catch {
            // Keep any frames already captured
          }
        }
      }
      if (frames.length === 0 && clip.videoWidth > 0 && clip.videoHeight > 0) {
        try {
          frames.push(makeImagePreview(clip, clip.videoWidth, clip.videoHeight, 720, frameBudget));
        } catch {
          // ignore
        }
      }
      if (frames.length > 0) return { mediaFrames: frames, isMediaVideo: true };
    } catch (err) {
      console.warn('Could not extract browser frames from video, continuing with prompt context:', err);
    }
    return { isMediaVideo: true };
  } finally {
    if (video) {
      video.removeAttribute('src');
      video.load();
    }
    URL.revokeObjectURL(url);
  }
}

export async function prepareMultiImagePreviews(files: Blob[]) {
  const capped = files.slice(0, 10);
  const budget = Math.min(900_000, Math.floor(4_200_000 / Math.max(1, capped.length)));
  const mediaItems: { mediaBase64: string; mimeType: 'image/jpeg' }[] = [];

  for (const file of capped) {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      mediaItems.push({
        mediaBase64: makeImagePreview(image, image.naturalWidth, image.naturalHeight, capped.length > 1 ? 1400 : 2400, budget),
        mimeType: 'image/jpeg',
      });
    } catch (err) {
      console.warn('Could not decode carousel photo preview in browser:', err);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  return {
    mediaItems,
    mediaBase64: mediaItems[0]?.mediaBase64,
    mimeType: 'image/jpeg' as const,
    isMediaVideo: false as const,
  };
}
