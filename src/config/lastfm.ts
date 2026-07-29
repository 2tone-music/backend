export type LastfmConfig = {
  apiKey: string;
  sharedSecret: string;
  apiBaseUrl: string;
  authUrl: string;
  callbackUrl: string;
};

export const lastfmConfig: LastfmConfig = {
  apiKey: process.env.LASTFM_API_KEY?.trim() || "",
  sharedSecret: process.env.LASTFM_SHARED_SECRET?.trim() || "",
  apiBaseUrl: process.env.LASTFM_API_BASE_URL?.trim() || "https://ws.audioscrobbler.com/2.0/",
  authUrl: process.env.LASTFM_AUTH_URL?.trim() || "https://www.last.fm/api/auth/",
  callbackUrl: process.env.LASTFM_CALLBACK_URL?.trim() || "http://localhost:4000/lastfm/callback"
};
