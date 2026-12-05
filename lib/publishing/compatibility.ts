import type { SocialPlatform } from '@/types';

export interface MediaDetails {
  mime_type: string;
  width?: number | null;
  height?: number | null;
  duration_seconds?: number | null;
  video_codec?: string | null;
}

export const captionLimits: Record<SocialPlatform, number> = {
  instagram: 2200,
  linkedin: 3000,
  youtube: 5000,
  facebook: 63206,
};

export function mediaCompatibilityError(
  platform: SocialPlatform,
  mediaInput?: MediaDetails | MediaDetails[]
) {
  const items = Array.isArray(mediaInput)
    ? mediaInput
    : mediaInput
    ? [mediaInput]
    : [];

  if (items.length > 10) {
    return 'A post can include at most 10 images.';
  }

  if (items.length > 1) {
    const allImages = items.every((item) =>
      ['image/jpeg', 'image/png', 'image/webp'].includes(item.mime_type || '')
    );
    if (!allImages) {
      return 'Multi-media posts only support photos (JPEG, PNG, WebP). Attach a single video file for video posts.';
    }
    if (platform === 'youtube') {
      return 'YouTube requires a video file (MP4, MOV). Convert your photos to a slideshow video first or deselect YouTube.';
    }
    return null;
  }

  const media = items[0];
  const mime = media?.mime_type;

  // YouTube strictly requires a video
  if (platform === 'youtube') {
    if (!media) return 'YouTube requires a video file (MP4, MOV, WebM).';
    if (!mime?.startsWith('video/')) {
      return 'YouTube requires a video (MP4, MOV, WEBM). Static photos cannot be uploaded directly to YouTube.';
    }
    return null;
  }

  // Instagram requires a photo or video
  if (platform === 'instagram') {
    if (!media) return 'Instagram requires an uploaded photo (JPEG, PNG) or video (MP4, MOV).';
    if (!['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'].includes(mime || '')) {
      return 'Instagram requires a photo (JPEG, PNG, WebP) or video (MP4, MOV).';
    }
    if (mime?.startsWith('video/') && media?.video_codec && !['h264', 'hevc'].includes(media.video_codec)) {
      return 'Instagram Reels require H.264 or HEVC video.';
    }
    return null;
  }

  // LinkedIn allows text posts, photos (JPEG, PNG, WebP), or video (MP4)
  if (platform === 'linkedin' && mime) {
    if (!['image/jpeg', 'image/png', 'image/webp', 'video/mp4'].includes(mime)) {
      return 'LinkedIn requires a photo (JPEG, PNG, WebP) or video (MP4).';
    }
  }

  // Facebook allows text posts, photos (JPEG, PNG, WebP), or video (MP4, MOV)
  if (platform === 'facebook' && mime) {
    if (!['image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'video/quicktime'].includes(mime)) {
      return 'Facebook requires a photo (JPEG, PNG, WebP) or video (MP4, MOV).';
    }
  }

  return null;
}
