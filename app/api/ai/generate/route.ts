import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { generateSocialContent, MediaGroundingError } from '@/lib/ai/gemini';
import { authorizeAI } from '@/lib/ai/request';
import { matchesMediaSignature } from '@/lib/publishing/media';

export const maxDuration = 60;

const aiPlatformSchema = z.enum(['linkedin', 'youtube', 'instagram', 'facebook', 'whatsapp']);

const Generate = z.object({
  prompt: z.string().trim().max(10000).optional(),
  userPrompt: z.string().trim().max(10000).optional(),
  language: z.enum(['English', 'Tamil', 'Tanglish']).default('English'),
  tone: z.enum(['Professional', 'Friendly', 'Funny', 'Motivational', 'Educational', 'Marketing', 'Viral-style',
    'Creative', 'Minimal', 'Promotional']).default('Professional'),
  mediaBase64: z.string().max(6_000_000).optional(),
  mediaFrames: z.array(z.string().max(1_000_000)).min(1).max(6).optional(),
  mimeType: z.enum(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']).optional(),
  isMediaVideo: z.boolean().default(false),
  targetPlatforms: z.array(aiPlatformSchema).min(1).max(5).optional(),
  alternatives: z.boolean().default(false),
  captionLength: z.enum(['short', 'standard', 'detailed']).default('detailed'),
  hashtagLimit: z.number().int().min(0).max(30).optional(),
});

export async function POST(req: NextRequest) {
  const access = await authorizeAI(req);
  if (access.response) return access.response;
  if (Number(req.headers.get('content-length')) > 8_000_000) {
    return NextResponse.json({ error: 'AI preview exceeds the size limit' }, { status: 413 });
  }
  const request = Generate.safeParse(await req.json().catch(() => null));
  if (!request.success) {
    console.warn('Invalid generation request:', request.error.issues);
    return NextResponse.json({ error: 'Invalid generation request: ' + request.error.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', ') }, { status: 400 });
  }
  const { mediaBase64, mediaFrames, mimeType, prompt, userPrompt, ...options } = request.data;
  const rawContext = (userPrompt || prompt || '').trim();
  const cleanMime = mimeType === 'image/jpg' ? 'image/jpeg' : mimeType;
  const rawBytes = (mediaBase64 && !options.isMediaVideo) ? Buffer.from(mediaBase64.replace(/^data:image\/[^;]+;base64,/, ''), 'base64') : undefined;
  const bytes = rawBytes && cleanMime && matchesMediaSignature(rawBytes, cleanMime) ? rawBytes : undefined;
  const rawFrames = mediaFrames?.map((frame) => Buffer.from(frame.replace(/^data:image\/[^;]+;base64,/, ''), 'base64'));
  const frames = rawFrames?.filter((frame) => matchesMediaSignature(frame, 'image/jpeg') || matchesMediaSignature(frame, 'image/png'));
  const context = rawContext || (
    options.isMediaVideo
      ? 'Create an elaborate, engaging video caption, catchy hook, SEO title, description, and hashtags'
      : bytes
      ? 'Create an elaborate, engaging photo caption, storytelling headline, and hashtags'
      : 'Create an elaborate, engaging social media post with title, caption, and hashtags'
  );
  try {
    const { source, ...data } = await generateSocialContent({
      ...options, userPrompt: context, mediaBuffer: bytes, mediaFrames: frames?.length ? frames : undefined, mimeType: bytes ? cleanMime : undefined,
      brand: access.brand,
    });
    return NextResponse.json({ success: true, data, variants: data.platforms, source, hashtagSource: 'AI relevance' });
  } catch (error) {
    if (error instanceof MediaGroundingError) return NextResponse.json({ error: error.message }, { status: 422 });
    const message = error instanceof Error ? error.message : 'Caption and title generation is unavailable. Check the AI provider configuration and quota, then try again.';
    console.error('AI generation failure:', message);
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
