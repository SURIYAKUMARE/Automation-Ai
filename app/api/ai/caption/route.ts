import { authorizeAI } from '@/lib/ai/request';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { generateSocialContent } from '@/lib/ai/gemini';
import { parseHashtagList, RATHINAM_DEFAULT_AUTO_TAGS } from '@/lib/branding/rathinam';
import { SupportedLanguage, SupportedTone } from '@/types';

const CaptionSchema = z.object({
  topic: z.string().min(1),
  platform: z.enum(['linkedin', 'instagram', 'facebook', 'youtube']).default('linkedin'),
  language: z.enum(['English', 'Tamil', 'Tanglish']).default('English'),
  tone: z.enum(['Professional', 'Friendly', 'Creative', 'Educational', 'Minimal', 'Promotional', 'Funny', 'Motivational', 'Marketing', 'Viral-style']).default('Professional'),
  captionLength: z.enum(['short', 'standard', 'detailed']).default('detailed'),
});

export async function POST(req: NextRequest) {
  const access = await authorizeAI(req);
  if (access.response) return access.response;
  try {
    const json = await req.json();
    const parsed = CaptionSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', details: parsed.error.format() }, { status: 400 });
    }

    const { topic, platform, language, tone, captionLength } = parsed.data;

    const result = await generateSocialContent({
      brand: access.brand,
      userPrompt: topic,
      targetPlatforms: [platform],
      language: language as SupportedLanguage,
      tone: tone as SupportedTone,
      captionLength,
      hashtagLimit: 12,
    });

    const platformVariant = result.platforms[platform] ?? Object.values(result.platforms).find(Boolean);
    if (!platformVariant) {
      return NextResponse.json({ error: 'Could not generate caption for the selected platform.' }, { status: 502 });
    }
    const hashtags = parseHashtagList([...RATHINAM_DEFAULT_AUTO_TAGS, ...(platformVariant.hashtags || [])]).slice(0, 12);

    return NextResponse.json({
      success: true,
      platform,
      title: platformVariant.title,
      caption: platformVariant.caption,
      hashtags,
      characterCount: platformVariant.character_count,
      source: result.source,
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
