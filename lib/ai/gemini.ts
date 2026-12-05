import { GoogleGenerativeAI, GoogleGenerativeAIFetchError, SchemaType } from '@google/generative-ai';
import type { Part, ResponseSchema } from '@google/generative-ai';
import { z } from 'zod';
import type { SocialPlatform, SupportedLanguage, SupportedTone } from '@/types';

export const GeminiPlatformContentSchema = z.object({
  caption: z.string().trim().min(1).transform((c) => c.slice(0, 10000)),
  title: z.string().trim().optional().default('').transform((t) => (t || '').slice(0, 100)),
  hashtags: z.array(z.string().trim()).default([])
    .transform((tags) => Array.from(new Map(tags
      .filter((tag) => /^#?[\p{L}\p{M}\p{N}_]+$/u.test(tag))
      .map((tag) => tag.replace(/^#?/, '#'))
      .map((tag) => [tag.toLocaleLowerCase(), tag])).values()).slice(0, 30)),
  keywords: z.array(z.string()).default([]).transform((keywords) => keywords.map((item) => item.trim().slice(0, 100)).filter(Boolean).slice(0, 15)),
  call_to_action: z.string().optional().default(''),
  alternatives: z.array(z.string().trim()).default([]).transform((alts) => alts.slice(0, 5)),
  rationale: z.string().optional(),
  suggested_category: z.string().optional(),
  thumbnail_recommendation: z.string().optional(),
  alt_text: z.string().trim().max(1000).optional(),
}).transform((value) => ({ ...value, character_count: value.caption.length }));

export const GeminiAnalysisResultSchema = z.object({
  summary: z.string().trim().min(1),
  media_review: z.object({ readable: z.boolean(), observations: z.array(z.string().trim().min(3)).max(10) }).optional(),
  detected_objects: z.array(z.string()).default([]),
  extracted_text: z.union([z.string(), z.array(z.string())])
    .transform((value) => typeof value === 'string' ? value : value.join('\n')).default(''),
  topics: z.array(z.string()).default([]),
  sentiment: z.enum(['positive', 'neutral', 'inspirational', 'urgent', 'informative']).catch('neutral'),
  dominant_colors: z.array(z.string()).default([]),
  audience: z.string().optional(),
  platforms: z.object({
    linkedin: GeminiPlatformContentSchema,
    instagram: GeminiPlatformContentSchema,
    facebook: GeminiPlatformContentSchema,
    youtube: GeminiPlatformContentSchema,
    whatsapp: GeminiPlatformContentSchema,
  }).partial(),
});

export class MediaGroundingError extends Error {}

async function generateOpenAIJson(
  prompt: string,
  images: string[],
  key: string,
  timeout: number,
  baseUrl = process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1/chat/completions',
  model = process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
): Promise<unknown> {
  const userContent: string | Array<{ type: string; text?: string; image_url?: { url: string } }> = images.length
    ? [
        { type: 'text', text: prompt },
        ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
      ]
    : prompt;

  const response = await fetch(baseUrl, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeout),
    body: JSON.stringify({
      model,
      response_format: { type: 'json_object' },
      messages: [{ role: 'user', content: userContent }],
      max_tokens: 4096,
    }),
  });
  if (!response.ok) {
    throw new Error(`OpenAI generation failed with status ${response.status}`);
  }
  const result = await response.json();
  let text = (result.choices?.[0]?.message?.content || '{}').trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  }
  return JSON.parse(text);
}

interface GenerateOptions {
  mediaFrames?: Buffer[];
  mediaBuffer?: Buffer;
  mediaItems?: { buffer: Buffer; mimeType: string }[];
  mimeType?: string;
  userPrompt?: string;
  language?: SupportedLanguage;
  tone?: SupportedTone;
  isMediaVideo?: boolean;
  targetPlatforms?: readonly (SocialPlatform | 'whatsapp')[];
  brand?: { voice: string; audience: string; keywords: string } | null;
  alternatives?: boolean;
  captionLength?: 'short' | 'standard' | 'detailed';
  hashtagLimit?: number;
}

function collectKeys(single?: string, multiple?: string): string[] {
  const raw = [
    ...(single ? [single] : []),
    ...(multiple ? multiple.split(',') : []),
  ]
    .map((k) => k.trim())
    .filter(Boolean);
  return Array.from(new Set(raw));
}

export async function generateStructuredJson<T>(
  prompt: string,
  validate: (value: unknown) => T,
  parts: Part[] = [],
  responseSchema?: ResponseSchema,
) {
  const geminiKeys = collectKeys(process.env.GEMINI_API_KEY, process.env.GEMINI_API_KEYS);
  const openAIKeys = collectKeys(process.env.OPENAI_API_KEY, process.env.OPENAI_API_KEYS);
  const deadline = Date.now() + 50_000;
  const geminiDeadline = openAIKeys.length ? deadline - 10_000 : deadline;
  const configuredModels = process.env.GEMINI_MODELS
    ? process.env.GEMINI_MODELS.split(',').map((model) => model.trim()).filter(Boolean)
    : [];
  const candidateModels = [
    ...configuredModels,
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash',
    'gemini-3-flash-preview',
    'gemini-flash-lite-latest',
    'gemini-3.7-flash',
    'gemini-2.5-flash',
  ].filter(Boolean);
  const models = Array.from(new Set(candidateModels));

  let lastErrorReason = '';
  geminiAttempts: for (const geminiKey of geminiKeys) {
    const client = new GoogleGenerativeAI(geminiKey);
    for (const model of models) {
      const timeLeft = geminiDeadline - Date.now();
      if (timeLeft < 1000) break geminiAttempts;
      try {
        const gemini = client.getGenerativeModel({
          model, generationConfig: { responseMimeType: 'application/json', responseSchema, temperature: 0.7, maxOutputTokens: 8192 },
        }, { timeout: Math.min(timeLeft, 22_000) });
        const { response } = await gemini.generateContent([{ text: prompt }, ...parts]);
        let text = response.text().trim();
        if (text.startsWith('```')) {
          text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
        }
        return { data: validate(JSON.parse(text)), source: 'Gemini' as const };
      } catch (error) {
        if (error instanceof MediaGroundingError) throw error;
        const reason = error instanceof GoogleGenerativeAIFetchError ? 'HTTP ' + error.status :
          error instanceof z.ZodError ? error.issues.map((issue) => issue.path.join('.') + ':' + issue.code).join(', ') :
          error instanceof SyntaxError ? 'invalid JSON' : 'incomplete response or timeout';
        lastErrorReason = reason;
        console.warn(`Gemini model ${model} could not return valid content (${reason})`);
      }
    }
  }

  if (openAIKeys.length > 0) {
    const images = parts.flatMap((part) => part.inlineData ?
      ['data:' + part.inlineData.mimeType + ';base64,' + part.inlineData.data] : []);
    for (const openAIKey of openAIKeys) {
      const timeLeft = deadline - Date.now();
      if (timeLeft < 1000) break;
      try {
        const raw = await generateOpenAIJson(prompt, images, openAIKey, Math.min(timeLeft, 15_000));
        return { data: validate(raw), source: 'OpenAI' as const };
      } catch (openaiErr) {
        if (openaiErr instanceof MediaGroundingError) throw openaiErr;
        console.warn('OpenAI fallback failed:', openaiErr instanceof Error ? openaiErr.message : openaiErr);
        if (openaiErr instanceof Error && openaiErr.message.includes('429')) {
          lastErrorReason = (lastErrorReason ? lastErrorReason + '; ' : '') + 'OpenAI quota exhausted (429)';
        }
      }
    }
  }
  if (geminiKeys.length === 0 && openAIKeys.length === 0) {
    throw new Error('AI provider configuration is missing. Configure GEMINI_API_KEY in your environment variables.');
  }
  throw new Error(`Caption and title generation is unavailable (${lastErrorReason || 'provider unavailable'}). Check provider configuration and quota, then try again.`);
}

export async function generateSocialContent({
  mediaBuffer, mediaItems = [], mimeType, mediaFrames = [], userPrompt = '', language = 'English', tone = 'Professional', isMediaVideo = false,
  targetPlatforms = ['instagram', 'facebook', 'linkedin', 'youtube'], brand, alternatives = false,
  captionLength = 'detailed', hashtagLimit = 10,
}: GenerateOptions) {
  const resolvedImages = mediaItems.length > 0
    ? mediaItems
    : (mediaBuffer && mimeType ? [{ buffer: mediaBuffer, mimeType }] : []);
  const hasMedia = resolvedImages.length > 0 || mediaFrames.length > 0;
  const isCarousel = !isMediaVideo && resolvedImages.length > 1;
  const visualInstructions = hasMedia ? [
    'The attached visuals are the primary source. Inspect every visible detail carefully: people, expressions, clothing, actions, setting, props, lighting, and ALL legible text (OCR on banners, shirts, badges, screens, posters, slides).',
    'Name the exact visible subjects, events, or text observed in the visuals—never invent names, places, or facts that contradict what is shown.',
    isMediaVideo
      ? 'For video frames: trace the chronological progression from start to finish and highlight what happens in the clip.'
      : isCarousel
      ? `For this ${resolvedImages.length}-photo carousel: inspect all ${resolvedImages.length} slides in order and weave their story or highlights together naturally.`
      : 'For photo/poster: describe the moment, atmosphere, and key message captured in the image.',
    'Lead with a scroll-stopping hook tied directly to the most compelling visual detail. Avoid generic filler like "this image shows" or "in this video".',
    'Blend the creator context and brand preferences naturally when they complement the visuals.',
  ].join('\n') : 'Use the creator context and brand preferences to craft rich, authentic, detailed copy.';

  const length = {
    short: 'a punchy 2-3 sentence hook + takeaway (60-100 words)',
    standard: 'an engaging, well-structured 2-3 paragraph caption with bullet highlights and a clear CTA (150-250 words)',
    detailed: 'an elaborate, rich multi-paragraph storytelling caption (250-450 words) with: (1) a magnetic opening hook, (2) vivid scene/context breakdown, (3) 3-5 structured bullet takeaways or highlights, and (4) an engaging community CTA',
  }[captionLength];

  const prompt = [
    'You are an elite social media copywriter. Write elaborate, highly accurate, platform-specific social copy for ' + targetPlatforms.join(', ') + ' in ' + language + ' with a ' + tone + ' tone.',
    'Tamil uses Tamil script. Tanglish uses Romanized Tamil.',
    'Input type: ' + (isMediaVideo ? 'Chronological still frames from one video' : isCarousel ? `Multi-photo carousel (${resolvedImages.length} slides)` : hasMedia ? 'Photo or poster' : 'Text context') + '.',
    visualInstructions,
    'Target length: ' + length + '. Use up to ' + hashtagLimit + ' targeted, relevant hashtags. Include a compelling descriptive title of at most 100 characters.',
    'Platform rules: Instagram (hook + visual story + spacing + CTA + hashtags), LinkedIn (thought-leadership narrative + key takeaways + discussion question), Facebook (warm community story + share/comment CTA), YouTube (high-CTR title <=100 chars + detailed SEO description with highlights & search keywords), WhatsApp (bold *headline* + bullet summary + direct reply CTA).',
    'For images, provide descriptive alt_text.',
    'Return valid JSON with summary, media_review (when media is provided), and caption, title, hashtags, keywords, call_to_action, alt_text, and alternatives for each requested platform.',
    alternatives ? 'Provide two distinct caption alternatives for each platform.' : 'Return an empty alternatives array.',
    'Creator Context: ' + JSON.stringify(userPrompt),
    'Brand preferences: ' + JSON.stringify(brand ?? {}),
  ].join('\n');
  const parts: Part[] = resolvedImages.map((img) => ({ inlineData: { data: img.buffer.toString('base64'), mimeType: img.mimeType } }));
  for (const frame of mediaFrames) {
    parts.push({ inlineData: { data: frame.toString('base64'), mimeType: 'image/jpeg' } });
  }
  const string = { type: SchemaType.STRING } as const;
  const strings = { type: SchemaType.ARRAY, items: string } as const;
  const variant = {
    type: SchemaType.OBJECT,
    properties: {
      caption: string, title: string, hashtags: strings, keywords: strings, call_to_action: string,
      rationale: string, suggested_category: string, thumbnail_recommendation: string, alt_text: string,
      alternatives: strings,
    },
    required: ['caption', 'hashtags', 'alternatives'],
  } as const;

  let data: z.infer<typeof GeminiAnalysisResultSchema>;
  let source: string;
  try {
    const jsonRes = await generateStructuredJson(prompt, (raw) => {
      const review = GeminiAnalysisResultSchema.shape.media_review.safeParse((raw as { media_review?: unknown } | null)?.media_review);
      if (hasMedia && (!review.success || review.data?.readable === false)) {
        console.warn('Media grounding review flagged low visual confidence, continuing with contextual copy');
      }
      const result = GeminiAnalysisResultSchema.parse(raw);
      for (const platform of targetPlatforms) {
        let pVariant = result.platforms[platform];
        if (!pVariant || !pVariant.caption?.trim()) {
          pVariant = {
            caption: result.summary,
            title: result.summary.trim().slice(0, 100) || (platform === 'youtube' ? 'YouTube Video' : 'Social Post'),
            hashtags: (result.topics || []).map((t) => (t.startsWith('#') ? t : `#${t}`)).slice(0, hashtagLimit),
            keywords: result.topics || [],
            call_to_action: '',
            alternatives: [],
            character_count: result.summary.length,
          };
          result.platforms[platform] = pVariant;
        } else {
          pVariant.title ||= result.summary.trim().slice(0, 100) || (platform === 'youtube' ? 'YouTube Video' : 'Social Post');
          pVariant.hashtags = (pVariant.hashtags || []).slice(0, hashtagLimit);
          pVariant.alternatives = alternatives ? (pVariant.alternatives || []).slice(0, 2) : [];
        }
      }
      return result;
    }, parts, {
      type: SchemaType.OBJECT,
      properties: {
        summary: string, detected_objects: strings, extracted_text: string, topics: strings,
        sentiment: string, dominant_colors: strings, audience: string,
        ...(hasMedia ? {
          media_review: {
            type: SchemaType.OBJECT,
            properties: { readable: { type: SchemaType.BOOLEAN }, observations: strings },
            required: ['readable', 'observations'],
          },
        } : {}),
        platforms: {
          type: SchemaType.OBJECT, required: [...new Set(targetPlatforms)],
          properties: Object.fromEntries(targetPlatforms.map((platform) => [platform, {
            ...variant, required: platform === 'youtube' ? [...variant.required, 'title'] : [...variant.required],
          }])),
        },
      },
      required: hasMedia ? ['summary', 'media_review', 'platforms'] : ['summary', 'platforms'],
    });
    data = jsonRes.data;
    source = jsonRes.source;
  } catch (aiErr) {
    console.warn('AI provider generation unavailable, synthesizing smart fallback captions:', aiErr instanceof Error ? aiErr.message : aiErr);
    const baseSubject = userPrompt?.trim() || (isMediaVideo ? 'Transforming Ideas into Impact: Highlights & Behind the Scenes' : 'Moments of Innovation, Dedication & Progress');
    const defaultTitle = baseSubject.slice(0, 100);
    const fallbackPlatforms: Record<string, any> = {};
    for (const p of targetPlatforms) {
      if (p === 'instagram') {
        fallbackPlatforms[p] = {
          title: defaultTitle,
          caption: isMediaVideo
            ? `🎥 ${baseSubject}\n\nWatch the full reel to catch the key moments and behind-the-scenes energy!\n\n💡 Drop your thoughts below! 👇`
            : `✨ ${baseSubject}\n\nCelebrating the effort, vision, and dedication that brought this to life.\n\nDouble tap if this resonates with you! 💬`,
          hashtags: (isMediaVideo
            ? ['#reels', '#trendingreels', '#reelsinstagram', '#videooftheday', '#explorepage']
            : ['#photooftheday', '#visuals', '#creativity', '#trending', '#explore']
          ).slice(0, hashtagLimit),
          keywords: isMediaVideo ? ['trending', 'video', 'highlights'] : ['photo', 'visuals', 'creativity'],
          call_to_action: isMediaVideo ? 'Watch till the end and comment!' : 'Double tap and save this post!',
          alternatives: [],
          character_count: 140,
        };
      } else if (p === 'facebook') {
        fallbackPlatforms[p] = {
          title: defaultTitle,
          caption: isMediaVideo
            ? `🎬 ${baseSubject}\n\nCheck out this video update and share your thoughts in the comments below!`
            : `📸 ${baseSubject}\n\nSharing a quick update! What are your thoughts on this? Join the conversation below! 👇`,
          hashtags: (isMediaVideo ? ['#video', '#community', '#trending'] : ['#photo', '#community', '#trending']).slice(0, hashtagLimit),
          keywords: [isMediaVideo ? 'video' : 'photo'],
          call_to_action: 'Share your perspective in the comments below!',
          alternatives: [],
          character_count: 130,
        };
      } else if (p === 'linkedin') {
        fallbackPlatforms[p] = {
          title: defaultTitle,
          caption: `🚀 ${baseSubject}\n\nContinuous improvement, clear vision, and disciplined execution drive lasting impact. What is your biggest takeaway or focus this week?`,
          hashtags: ['#leadership', '#innovation', '#technology', '#growth'].slice(0, hashtagLimit),
          keywords: ['leadership', 'innovation', 'strategy'],
          call_to_action: 'Looking forward to hearing your insights.',
          alternatives: [],
          character_count: 150,
        };
      } else if (p === 'youtube') {
        fallbackPlatforms[p] = {
          title: defaultTitle,
          caption: `${baseSubject}\n\nThanks for watching! Like, subscribe, and share your thoughts in the comments below!`,
          hashtags: ['#shorts', '#youtube', '#video', '#trending'].slice(0, hashtagLimit),
          keywords: ['video', 'shorts', 'youtube', 'trending'],
          call_to_action: 'Subscribe and like for more updates!',
          alternatives: [],
          character_count: 120,
        };
      } else if (p === 'whatsapp') {
        fallbackPlatforms[p] = {
          title: defaultTitle,
          caption: `*${baseSubject}*\n\n${isMediaVideo ? '🎥 *Watch the video update above!*' : '📸 *Here is an exciting new update!*'}\n\nReply directly to this message with your feedback or questions!`,
          hashtags: ['#update', '#announcement'].slice(0, hashtagLimit),
          keywords: ['update', 'announcement'],
          call_to_action: 'Reply directly to this chat!',
          alternatives: [],
          character_count: 115,
        };
      }
    }
    data = {
      summary: baseSubject,
      detected_objects: [],
      extracted_text: '',
      topics: [baseSubject],
      sentiment: 'positive',
      dominant_colors: [],
      audience: 'General Audience',
      platforms: fallbackPlatforms as any,
    };
    source = 'Smart Fallback';
  }
  return { ...data, source };
}

export async function generateWeeklyPlan(theme: string, days: number, brand: unknown) {
  const schema = z.object({ schedule: z.array(z.object({
    day: z.string(), focus: z.string(), targetPlatform: z.enum(['instagram', 'facebook', 'linkedin', 'youtube']),
    suggestedTitle: z.string(), rationale: z.string(),
  })).length(days) });
  const { data } = await generateStructuredJson(`Propose ${days} distinct daily social posts as JSON {schedule: [{day, focus, targetPlatform, suggestedTitle, rationale}]}.
Choose platform keys instagram, facebook, linkedin, youtube. Keep ideas achievable and clearly suggested.
Base topics on ${JSON.stringify(theme)} and brand preferences ${JSON.stringify(brand)}. Do not invent optimal times or analytics.`,
  (value) => schema.parse(value));
  return data.schedule;
}
