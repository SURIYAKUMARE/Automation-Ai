import type { SocialPlatform } from '@/types';

export const RATHINAM_CAMPUS_NAME = 'Rathinam Technical Campus';

export const RATHINAM_BRAND_PRESET = {
  organization: 'Rathinam Technical Campus',
  timezone: 'Asia/Kolkata',
  voice:
    'Proud, inspiring, student-first engineering & innovation voice representing Rathinam Technical Campus, Coimbatore. Celebrate placements, hackathons, research, cultural fests, and everyday campus life.',
  audience:
    'Engineering students, aspirants, parents, alumni, tech recruiters, faculty, and Coimbatore technology communities.',
  keywords:
    'Rathinam Technical Campus, #RathinamTechnicalCampus, RTC Coimbatore, Rathinam Group, Engineering, Placements, Innovation, Campus Life',
} as const;

export const RATHINAM_CORE_HASHTAGS = [
  '#RathinamTechnicalCampus',
  '#RathinamTechnicalCampusCoimbatore',
  '#Rathinam',
  '#RTC',
  '#RTCCoimbatore',
  '#RathinamGroup',
  '#RathinamGroupOfInstitutions',
  '#RathinamInstitutions',
  '#RathinamTech',
  '#LifeAtRathinam',
  '#ProudRathinamite',
] as const;

export const RATHINAM_COMMUNITY_HASHTAGS = [
  '#Coimbatore',
  '#Eachanari',
  '#CoimbatoreColleges',
  '#TamilNaduEngineering',
  '#Rathinamites',
  '#CampusLife',
  '#StudentLife',
  '#CoimbatoreEvents',
] as const;

export const RATHINAM_ACADEMIC_HASHTAGS = [
  '#EngineeringCollege',
  '#TechCampus',
  '#FutureEngineers',
  '#CampusPlacements',
  '#InnovationHub',
  '#Hackathon',
  '#AdmissionsOpen',
  '#BTech',
  '#BE',
  '#CareerReady',
] as const;

export const RATHINAM_HASHTAG_PACKS = [
  {
    id: 'core',
    label: 'Official RTC',
    description: 'Primary Rathinam Technical Campus identity tags',
    tags: RATHINAM_CORE_HASHTAGS,
  },
  {
    id: 'community',
    label: 'Campus & Coimbatore',
    description: 'Student life, campus culture & Coimbatore discovery tags',
    tags: RATHINAM_COMMUNITY_HASHTAGS,
  },
  {
    id: 'academic',
    label: 'Tech & Placements',
    description: 'Engineering, hackathons, placements & admissions tags',
    tags: RATHINAM_ACADEMIC_HASHTAGS,
  },
] as const;

export const ALL_RATHINAM_HASHTAGS: readonly string[] = Array.from(
  [
    ...RATHINAM_CORE_HASHTAGS,
    ...RATHINAM_COMMUNITY_HASHTAGS,
    ...RATHINAM_ACADEMIC_HASHTAGS,
  ].reduce((map, tag) => {
    const key = tag.toLowerCase();
    if (!map.has(key)) map.set(key, tag);
    return map;
  }, new Map<string, string>()).values()
);

export const RATHINAM_DEFAULT_AUTO_TAGS = [
  '#RathinamTechnicalCampus',
  '#RTC',
  '#RTCCoimbatore',
  '#RathinamGroup',
  '#LifeAtRathinam',
  '#Coimbatore',
] as const;

export const RATHINAM_PROMPT_TEMPLATES = [
  {
    label: 'RTC Event Highlight',
    platform: 'instagram' as SocialPlatform,
    title: 'Highlights from Rathinam Technical Campus',
    prompt:
      'Write an energetic campus recap for Rathinam Technical Campus celebrating student innovation, stage moments, and community energy in Coimbatore.',
  },
  {
    label: 'RTC Placement Win',
    platform: 'linkedin' as SocialPlatform,
    title: 'Placement Milestone at Rathinam Technical Campus',
    prompt:
      'Announce an impressive student campus placement milestone at Rathinam Technical Campus, highlighting industry-ready skills, faculty mentorship, and recruiter partnerships.',
  },
  {
    label: 'Hackathon & Tech Fest',
    platform: 'youtube' as SocialPlatform,
    title: 'Inside the Innovation Hackathon at Rathinam Technical Campus',
    prompt:
      'Highlight engineering students building AI, web, and hardware prototypes during our technical symposium at Rathinam Technical Campus.',
  },
  {
    label: 'Admissions & Campus Tour',
    platform: 'facebook' as SocialPlatform,
    title: 'Discover Future Engineering at Rathinam Technical Campus',
    prompt:
      'Invite prospective B.E. / B.Tech students and parents to explore modern labs, incubation centers, and vibrant campus life at Rathinam Technical Campus, Eachanari, Coimbatore.',
  },
] as const;

/**
 * Parses whitespace- or comma-separated hashtags, deduplicating case-insensitively
 * while ensuring a leading `#` and capping cleanly to platform limits.
 */
export function parseHashtagList(input: string | readonly string[]): string[] {
  const rawList = Array.isArray(input)
    ? input
    : String(input || '')
        .split(/[\s,]+/)
        .map((t) => t.trim())
        .filter(Boolean);

  const unique = new Map<string, string>();
  for (const item of rawList) {
    const clean = item.replace(/^#+/, '').trim();
    if (!clean || !/^[\p{L}\p{M}\p{N}_]+$/u.test(clean)) continue;
    const normalized = `#${clean}`;
    const key = normalized.toLowerCase();
    if (!unique.has(key)) unique.set(key, normalized);
  }
  return Array.from(unique.values());
}

/**
 * Merges new hashtags into existing tags without case-insensitive duplicates.
 * Default limit 30 matches Instagram's API cap while keeping newly requested tags if room exists.
 */
export function mergeHashtags(
  existing: string | readonly string[],
  additions: readonly string[],
  maxTags = 30,
  prioritizeAdditions = false
): string {
  const map = new Map<string, string>();
  const primary = prioritizeAdditions ? parseHashtagList(additions) : parseHashtagList(existing);
  const secondary = prioritizeAdditions ? parseHashtagList(existing) : parseHashtagList(additions);
  for (const tag of primary) {
    const key = tag.toLowerCase();
    if (map.size >= maxTags && !map.has(key)) break;
    if (!map.has(key)) map.set(key, tag);
  }
  for (const tag of secondary) {
    const key = tag.toLowerCase();
    if (map.size >= maxTags && !map.has(key)) break;
    if (!map.has(key)) map.set(key, tag);
  }
  return Array.from(map.values()).slice(0, maxTags).join(' ');
}

export function toggleHashtag(
  existing: string | readonly string[],
  tag: string,
  maxTags = 30
): string {
  const clean = `#${tag.replace(/^#+/, '').trim()}`;
  const current = parseHashtagList(existing);
  const exists = current.some((item) => item.toLowerCase() === clean.toLowerCase());
  if (exists) {
    return current.filter((item) => item.toLowerCase() !== clean.toLowerCase()).join(' ');
  }
  return mergeHashtags(current, [clean], maxTags);
}
