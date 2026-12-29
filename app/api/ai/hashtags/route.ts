import { authorizeAI } from '@/lib/ai/request';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { generateSocialContent } from '@/lib/ai/gemini';
import { parseHashtagList, RATHINAM_DEFAULT_AUTO_TAGS } from '@/lib/branding/rathinam';

const HashtagsSchema = z.object({
  topic: z.string().min(1),
  count: z.number().int().min(1).max(30).optional().default(12),
});

export async function POST(req: NextRequest) {
  const access = await authorizeAI(req);
  if (access.response) return access.response;
  try {
    const json = await req.json();
    const parsed = HashtagsSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
    }

    const { topic } = parsed.data;
    const result = await generateSocialContent({
      brand: access.brand,
      userPrompt: `Generate relevant hashtags for: ${topic}`,
      targetPlatforms: ['linkedin', 'instagram', 'facebook'],
      hashtagLimit: 12,
    });

    const combined = parseHashtagList([
      ...RATHINAM_DEFAULT_AUTO_TAGS,
      ...(result.platforms.linkedin?.hashtags || []),
      ...(result.platforms.instagram?.hashtags || []),
      ...(result.platforms.facebook?.hashtags || []),
    ]);

    return NextResponse.json({
      success: true,
      topic,
      source: 'AI relevance + Official RTC',
      hashtags: combined.slice(0, Math.max(parsed.data.count, RATHINAM_DEFAULT_AUTO_TAGS.length)),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
