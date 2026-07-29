export { YouTubeMusicClient, isYouTubeHostname, normalizeYouTubeHostname, parseYouTubeId } from "./client";
export type { ParsedYouTubeRef } from "./client";
export { YouTubeDownloadProviderAdapter } from "./download-adapter";
export { YtDlpExtractor } from "./extractor";
export { YtMusicHelper } from "./ytmusic-helper";
export {
  YouTubeApiError,
  YouTubeConfigError,
  YouTubeExtractionError,
  YouTubePlaybackError,
  YouTubeUnsupportedCatalogOperationError
} from "./errors";
export type {
  YouTubeAudioFormat,
  YouTubeExtraction
} from "./types";
