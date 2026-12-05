import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { createAdminClient } from '@/lib/supabase/admin';
import { signMedia } from '@/lib/publishing/media';
import { generateVideoFromImageWithFFmpeg, resolveBinaryPath } from '@/lib/publishing/media-inspection';

const run = promisify(execFile);

/**
 * Ensures any image sent to Instagram is a JPEG within Instagram's supported aspect ratio bounds (4:5 to 1.91:1).
 * Leaves compliant JPEG assets untouched to avoid unnecessary work.
 */
export async function ensureInstagramCompliantImageUrl(
  db: ReturnType<typeof createAdminClient>,
  userId: string,
  asset: { id: string; file_path: string; mime_type: string; width?: number | null; height?: number | null },
  signedUrl: string
): Promise<string> {
  const ratio = asset.width && asset.height ? asset.width / asset.height : null;
  const ratioOk = ratio === null || (ratio >= 0.8 && ratio <= 1.91);
  if (asset.mime_type === 'image/jpeg' && ratioOk) {
    return signedUrl;
  }

  try {
    const downloaded = await db.storage.from('media-assets').download(asset.file_path);
    if (downloaded.error || !downloaded.data) return signedUrl;
    const rawBytes = Buffer.from(await downloaded.data.arrayBuffer());
    const image = sharp(rawBytes, { limitInputPixels: 40_000_000 }).rotate();
    const meta = await image.metadata();
    const w = meta.width || asset.width || 1080;
    const h = meta.height || asset.height || 1080;
    const imgRatio = w / h;

    let targetW = w;
    let targetH = h;
    if (imgRatio < 0.8) {
      targetW = 1080;
      targetH = 1350;
    } else if (imgRatio > 1.91) {
      targetW = 1080;
      targetH = 566;
    } else if (Math.max(w, h) > 1440) {
      const scale = 1440 / Math.max(w, h);
      targetW = Math.round(w * scale);
      targetH = Math.round(h * scale);
    }

    const jpegBuffer = await image
      .resize(targetW, targetH, {
        fit: imgRatio < 0.8 || imgRatio > 1.91 ? 'contain' : 'inside',
        background: { r: 15, g: 23, b: 42 },
      })
      .flatten({ background: { r: 255, g: 255, b: 255 } })
      .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
      .toBuffer();

    const derivPath = `${userId}/ig-${asset.id}.jpg`;
    const uploaded = await db.storage.from('media-assets').upload(derivPath, jpegBuffer, {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (uploaded.error) return signedUrl;
    return await signMedia(derivPath, userId, 86400);
  } catch {
    return signedUrl;
  }
}

/**
 * Transcodes WebM or non-H264 videos to a compliant H.264/AAC MP4 when FFmpeg is available on the server.
 */
export async function transcodeVideoToMp4WithFFmpeg(
  videoBytes: Buffer
): Promise<{ videoBuffer: Buffer; duration: number; width: number; height: number } | null> {
  const folder = await mkdtemp(join(tmpdir(), 'socialflow-transcode-'));
  try {
    const inputPath = join(folder, 'input.bin');
    const outputPath = join(folder, 'output.mp4');
    await writeFile(inputPath, videoBytes);

    const ffmpeg = resolveBinaryPath('ffmpeg');
    const ffprobe = resolveBinaryPath('ffprobe');

    await run(ffmpeg, [
      '-y',
      '-i', inputPath,
      '-c:v', 'libx264',
      '-preset', 'veryfast',
      '-crf', '23',
      '-pix_fmt', 'yuv420p',
      '-vf', "scale='min(1920,iw)':'-2'",
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      outputPath,
    ], { timeout: 90_000, windowsHide: true });

    const probeStdout = await run(ffprobe, [
      '-v', 'error',
      '-show_entries', 'format=duration:stream=width,height',
      '-of', 'json',
      outputPath,
    ], { encoding: 'utf-8', timeout: 15_000, windowsHide: true });

    const probeData = JSON.parse(probeStdout.stdout);
    const duration = Number(probeData.format?.duration) || 10;
    const stream = probeData.streams?.[0];
    const videoBuffer = await readFile(outputPath);
    return {
      videoBuffer,
      duration,
      width: stream?.width || 1280,
      height: stream?.height || 720,
    };
  } catch {
    return null;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/**
 * Combines 1 to 10 static images into a single 1080p MP4 slideshow video with silent AAC audio for YouTube.
 */
export async function generateSlideshowFromImagesWithFFmpeg(
  imageBuffers: Buffer[],
  secondsPerSlide = 4
): Promise<{ videoBuffer: Buffer; duration: number; width: number; height: number }> {
  if (imageBuffers.length === 1) {
    return generateVideoFromImageWithFFmpeg(imageBuffers[0], Math.max(15, secondsPerSlide * 4));
  }

  const folder = await mkdtemp(join(tmpdir(), 'socialflow-slideshow-'));
  try {
    const concatLines: string[] = [];
    for (let i = 0; i < imageBuffers.length; i++) {
      const framePath = join(folder, `slide-${String(i).padStart(2, '0')}.jpg`);
      const normalized = await sharp(imageBuffers[i], { limitInputPixels: 40_000_000 })
        .rotate()
        .resize(1920, 1080, { fit: 'contain', background: { r: 15, g: 23, b: 42 } })
        .flatten({ background: { r: 15, g: 23, b: 42 } })
        .jpeg({ quality: 92 })
        .toBuffer();
      await writeFile(framePath, normalized);
      const escaped = framePath.replace(/\\/g, '/').replace(/'/g, "'\\''");
      concatLines.push(`file '${escaped}'`);
      concatLines.push(`duration ${secondsPerSlide}`);
    }
    // FFmpeg concat demuxer requires repeating the final file without duration
    const lastEscaped = join(folder, `slide-${String(imageBuffers.length - 1).padStart(2, '0')}.jpg`)
      .replace(/\\/g, '/')
      .replace(/'/g, "'\\''");
    concatLines.push(`file '${lastEscaped}'`);

    const listPath = join(folder, 'slides.txt');
    const outputPath = join(folder, 'slideshow.mp4');
    await writeFile(listPath, concatLines.join('\n'), 'utf8');

    const totalDuration = imageBuffers.length * secondsPerSlide;
    const ffmpeg = resolveBinaryPath('ffmpeg');
    await run(ffmpeg, [
      '-y',
      '-f', 'concat',
      '-safe', '0',
      '-i', listPath,
      '-f', 'lavfi',
      '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
      '-c:v', 'libx264',
      '-preset', 'ultrafast',
      '-r', '25',
      '-t', String(totalDuration),
      '-pix_fmt', 'yuv420p',
      '-c:a', 'aac',
      '-b:a', '128k',
      '-movflags', '+faststart',
      '-shortest',
      outputPath,
    ], { timeout: 60_000, windowsHide: true });

    const videoBuffer = await readFile(outputPath);
    return { videoBuffer, duration: totalDuration, width: 1920, height: 1080 };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
