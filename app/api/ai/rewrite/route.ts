import { authorizeAI } from '@/lib/ai/request';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { generateSocialContent } from '@/lib/ai/gemini';
import { parseHashtagList, RATHINAM_DEFAULT_AUTO_TAGS } from '@/lib/branding/rathinam';
import { SupportedTone } from '@/types';

const RewriteSchema = z.object({
  text: z.string().min(1),
  tone: z.enum(['Professional', 'Friendly', 'Creative', 'Educational', 'Minimal', 'Promotional']).default('Professional'),
});

export async function POST(req: NextRequest) {
  const access = await authorizeAI(req);
  if (access.response) return access.response;
  try {
    const json = await req.json();
    const parsed = RewriteSchema.safeParse(json);
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input' }, { status: 400 });
    }

    const { text, tone } = parsed.data;
    const result = await generateSocialContent({
      brand: access.brand,
      userPrompt: `Rewrite this post text with professional depth and a ${tone} tone: "${text}"`,
      targetPlatforms: ['linkedin'],
      tone: tone as SupportedTone,
      captionLength: 'detailed',
      hashtagLimit: 12,
    });

    const variant = result.platforms.linkedin ?? Object.values(result.platforms).find(Boolean);
    if (!variant) return NextResponse.json({ error: 'Could not rewrite caption.' }, { status: 502 });

    return NextResponse.json({
      success: true,
      originalText: text,
      targetTone: tone,
      rewrittenCaption: variant.caption,
      hashtags: parseHashtagList([...RATHINAM_DEFAULT_AUTO_TAGS, ...(variant.hashtags || [])]).slice(0, 12),
    });
  } catch (err: any) {
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}
