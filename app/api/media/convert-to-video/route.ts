import { NextRequest, NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth/session';
import { generateVideoFromImageWithFFmpeg } from '@/lib/publishing/media-inspection';
import { generateSlideshowFromImagesWithFFmpeg } from '@/lib/publishing/media-normalization';

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const user = await getSessionUser(req);
  if (!user) return NextResponse.json({ error: 'Sign in required' }, { status: 401 });

  try {
    const formData = await req.formData();
    const multiFiles = formData.getAll('files').filter((f): f is File => typeof f !== 'string');
    const singleFile = formData.get('file');
    const imageFiles = multiFiles.length > 0
      ? multiFiles
      : (singleFile && typeof singleFile !== 'string' ? [singleFile] : []);

    if (imageFiles.length === 0) {
      return NextResponse.json({ error: 'Please upload an image file to convert' }, { status: 400 });
    }
    if (imageFiles.length > 10) {
      return NextResponse.json({ error: 'Slideshow conversion supports up to 10 images' }, { status: 400 });
    }

    const buffers = await Promise.all(imageFiles.map(async (file) => Buffer.from(await file.arrayBuffer())));
    const requestedDuration = Number(formData.get('duration'));

    const { videoBuffer, duration: probedDuration, width, height } = buffers.length === 1
      ? await generateVideoFromImageWithFFmpeg(
          buffers[0],
          Math.min(60, Math.max(5, requestedDuration || 30))
        )
      : await generateSlideshowFromImagesWithFFmpeg(
          buffers,
          Math.min(10, Math.max(2, Number.isFinite(requestedDuration) && requestedDuration > 0
            ? Math.round(requestedDuration / buffers.length)
            : 4))
        );

    const baseName = (imageFiles[0].name || 'slideshow').replace(/\.[^/.]+$/, '');
    const filename = buffers.length > 1
      ? `${baseName}-carousel-${buffers.length}slides-youtube.mp4`
      : `${baseName}-youtube-30s.mp4`;

    return new NextResponse(new Uint8Array(videoBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Disposition': `attachment; filename="${encodeURIComponent(filename)}"`,
        'X-Video-Duration': String(probedDuration),
        'X-Video-Width': String(width),
        'X-Video-Height': String(height),
      },
    });
  } catch (error) {
    console.error('FFmpeg video conversion error:', error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Could not convert image with FFmpeg' },
      { status: 500 }
    );
  }
}
