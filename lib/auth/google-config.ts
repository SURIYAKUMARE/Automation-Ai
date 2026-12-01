function readOAuthPair(id: string | undefined, secret: string | undefined) {
  const clientId = id?.trim();
  const clientSecret = secret?.trim();
  if (!clientId?.endsWith('.apps.googleusercontent.com') || !clientSecret ||
    [clientId, clientSecret].some((value) => /(?:your[-_]|placeholder|example|mock[-_])/i.test(value))) return null;
  return { clientId, clientSecret };
}

export function getGoogleOAuthConfig() {
  return readOAuthPair(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET);
}

export function getYouTubeOAuthConfig() {
  const dedicated = Boolean(process.env.YOUTUBE_CLIENT_ID?.trim() || process.env.YOUTUBE_CLIENT_SECRET?.trim());
  if (!dedicated) return getGoogleOAuthConfig();
  return readOAuthPair(process.env.YOUTUBE_CLIENT_ID, process.env.YOUTUBE_CLIENT_SECRET);
}
