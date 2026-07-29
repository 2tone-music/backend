export type SoundCloudConfig = {
  clientId?: string;
  appVersion: string;
  appLocale: string;
  apiBaseUrl: string;
  oauthAccessToken?: string;
};

export const soundCloudConfig: SoundCloudConfig = {
  clientId: process.env.SOUNDCLOUD_CLIENT_ID?.trim() || undefined,
  appVersion: process.env.SOUNDCLOUD_APP_VERSION?.trim() || "1780583681",
  appLocale: process.env.SOUNDCLOUD_APP_LOCALE?.trim() || "en",
  apiBaseUrl: process.env.SOUNDCLOUD_API_BASE_URL?.trim() || "https://api-v2.soundcloud.com",
  oauthAccessToken: process.env.SOUNDCLOUD_OAUTH_ACCESS_TOKEN?.trim() || undefined
};
