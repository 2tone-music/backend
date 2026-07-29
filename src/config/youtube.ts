import { readCsvEnv, readPositiveIntEnv } from "./env";

export type YouTubePreferredFormat = "opus" | "m4a";

export type YouTubeConfig = {

  ytdlpPath: string;

  pythonPath: string;

  ytmusicHelperPath: string;

  poProviderBaseUrl?: string;

  playerClients: string[];

  preferredFormat: YouTubePreferredFormat;

  cookiesFile?: string;

  ytmusicLocation: string;
  ytmusicLanguage: string;

  extractionCacheTtlSeconds: number;

  metadataCacheTtlSeconds: number;
};

function readPreferredFormat(): YouTubePreferredFormat {
  const raw = process.env.YT_PREFERRED_FORMAT?.trim().toLowerCase();
  return raw === "m4a" ? "m4a" : "opus";
}

export const youtubeConfig: YouTubeConfig = {
  ytdlpPath: process.env.YTDLP_PATH?.trim() || "yt-dlp",
  pythonPath: process.env.YT_PYTHON_PATH?.trim() || "python3",
  ytmusicHelperPath:
    process.env.YT_MUSIC_HELPER_PATH?.trim()
    || new URL("../providers/youtube/ytmusic_helper.py", import.meta.url).pathname,
  poProviderBaseUrl: process.env.YT_PO_PROVIDER_URL?.trim() || undefined,

  playerClients: readCsvEnv("YT_PLAYER_CLIENTS", []),
  preferredFormat: readPreferredFormat(),
  cookiesFile: process.env.YT_COOKIES_FILE?.trim() || undefined,
  ytmusicLocation: process.env.YT_MUSIC_LOCATION?.trim() || "US",
  ytmusicLanguage: process.env.YT_MUSIC_LANGUAGE?.trim() || "en",
  extractionCacheTtlSeconds: readPositiveIntEnv("YT_EXTRACTION_CACHE_TTL_SECONDS", 5 * 60 * 60),
  metadataCacheTtlSeconds: readPositiveIntEnv("YT_METADATA_CACHE_TTL_SECONDS", 10 * 60)
};
