import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth/session';

interface ValidationRequest {
  fileName?: string;
  mimeType: string;
  sizeBytes: number;
  width?: number;
  height?: number;
  itemCount?: number;
  platforms?: string[];
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  try {
    const body = (await req.json().catch(() => null)) as ValidationRequest | null;
    if (!body || typeof body.mimeType !== 'string' || typeof body.sizeBytes !== 'number' || !Number.isFinite(body.sizeBytes) || body.sizeBytes <= 0) {
      return NextResponse.json({ success: false, error: 'Provide valid mimeType and positive sizeBytes' }, { status: 400 });
    }
    const { mimeType, sizeBytes, width, height, itemCount = 1, platforms = ['instagram', 'facebook', 'linkedin'] } = body;

    const errors: string[] = [];
    const warnings: string[] = [];

    const isVideo = mimeType.startsWith('video/');
    const isImage = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(mimeType.toLowerCase());

    if (!isImage && !isVideo) {
      errors.push(`Unsupported MIME type: ${mimeType}. Supported types: image/jpeg, image/png, image/webp, video/mp4, video/quicktime.`);
    }

    if (itemCount > 10) {
      errors.push('Carousels support up to 10 photos per post.');
    }
    if (isVideo && itemCount > 1) {
      errors.push('Videos cannot be combined inside a multi-photo carousel.');
    }

    // Platform specific validations
    for (const platform of platforms) {
      if (platform === 'instagram') {
        if (isImage) {
          if (sizeBytes > 8 * 1024 * 1024) {
            errors.push('Instagram image exceeds 8MB limit.');
          }
          if (mimeType.toLowerCase() !== 'image/jpeg' && mimeType.toLowerCase() !== 'image/jpg') {
            warnings.push('Non-JPEG photos will be normalized to JPEG automatically before publishing to Instagram.');
          }
          if (width && height) {
            const ratio = width / height;
            if (ratio < 0.79 || ratio > 1.92) {
              warnings.push(`Instagram aspect ratio (${ratio.toFixed(2)}) will be padded into the 4:5 (0.8) to 1.91:1 range before publishing.`);
            }
          }
        } else if (isVideo) {
          if (sizeBytes > 150 * 1024 * 1024) {
            errors.push('Instagram video exceeds 150MB limit for Graph API publish.');
          }
        }
      }

      if (platform === 'facebook') {
        if (isImage && sizeBytes > 10 * 1024 * 1024) {
          errors.push('Facebook image exceeds 10MB limit.');
        }
        if (isVideo && sizeBytes > 1024 * 1024 * 1024) {
          errors.push('Facebook video exceeds 1GB limit.');
        }
      }

      if (platform === 'linkedin') {
        if (isImage && sizeBytes > 8 * 1024 * 1024) {
          errors.push('LinkedIn image exceeds 8MB limit.');
        }
        if (isVideo && sizeBytes > 200 * 1024 * 1024) {
          errors.push('LinkedIn video exceeds 200MB limit for standard UGC API.');
        }
      }

      if (platform === 'youtube') {
        if (!isVideo) {
          errors.push('YouTube requires video format (MP4/MOV). Convert photos into a slideshow video first.');
        }
      }
    }

    return NextResponse.json({
      success: errors.length === 0,
      isValid: errors.length === 0,
      errors,
      warnings,
      details: {
        fileType: isVideo ? 'video' : 'image',
        sizeFormatted: `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`,
        aspectRatio: width && height ? `${(width / height).toFixed(2)} (${width}x${height})` : 'unknown',
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Failed to validate media';
    return NextResponse.json(
      { success: false, error: message },
      { status: 400 }
    );
  }
}
