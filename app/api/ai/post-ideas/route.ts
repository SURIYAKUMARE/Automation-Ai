import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { generateStructuredJson } from '@/lib/ai/gemini';
import { authorizeAI } from '@/lib/ai/request';

const PostIdeasSchema = z.object({
  niche: z.string().trim().min(1).max(200),
  platform: z.enum(['instagram', 'facebook', 'linkedin', 'youtube']).optional(),
  count: z.number().int().min(1).max(10).default(5),
  language: z.enum(['English', 'Tamil', 'Tanglish']).default('English'),
  tone: z.string().trim().max(40).default('Professional'),
});

const IdeasResponseSchema = z.object({
  ideas: z.array(
    z.object({
      id: z.string().trim().min(1).max(40),
      title: z.string().trim().min(1).max(160),
      hook: z.string().trim().min(1).max(400),
      suggestedPlatform: z.enum(['instagram', 'facebook', 'linkedin', 'youtube']),
      format: z.string().trim().max(60).optional(),
    })
  ).min(1).max(10),
  detectedTopics: z.array(z.string().trim()).default([]),
});

export async function POST(req: NextRequest) {
  const access = await authorizeAI(req);
  if (access.response) return access.response;

  try {
    const json = await req.json().catch(() => null);
    const parsed = PostIdeasSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Provide a valid niche/topic (1-200 characters).' }, { status: 400 });
    }

    const { niche, platform, count, language, tone } = parsed.data;
    const platformHint = platform
      ? `Focus all ideas on ${platform}, using "${platform}" for suggestedPlatform.`
      : 'Mix across instagram, facebook, linkedin, and youtube as appropriate.';

    const prompt = [
      `Generate ${count} distinct, high-engagement social media post concepts for the niche: ${JSON.stringify(niche)}.`,
      `Language: ${language}. Tone: ${tone}.`,
      platformHint,
      `Brand preferences: ${JSON.stringify(access.brand ?? {})}.`,
      'Return valid JSON matching { ideas: [{ id, title, hook, suggestedPlatform, format }], detectedTopics: [string] }.',
      'Each hook must be a specific, scroll-stopping opening line ready to use in a real post.',
    ].join('\n');

    const { data, source } = await generateStructuredJson(prompt, (raw) => IdeasResponseSchema.parse(raw));

    return NextResponse.json({
      success: true,
      niche,
      ideas: data.ideas.slice(0, count),
      detectedTopics: data.detectedTopics,
      source,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Could not generate post ideas right now.';
    return NextResponse.json({ error: message }, { status: 503 });
  }
}
