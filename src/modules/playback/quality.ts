

export const TIDAL_QUALITIES = ["auto", "low", "high", "lossless", "hires"] as const;
export type TidalQuality = (typeof TIDAL_QUALITIES)[number];

export const SOUNDCLOUD_QUALITIES = ["low", "medium", "high"] as const;
export type SoundCloudQuality = (typeof SOUNDCLOUD_QUALITIES)[number];

export { YOUTUBE_QUALITY_ITAGS as YOUTUBE_QUALITIES, type YouTubeQualityItag as YouTubeQuality } from "../../providers/youtube/types";
import { YOUTUBE_QUALITY_ITAGS, type YouTubeQualityItag } from "../../providers/youtube/types";

export const YOUTUBE_QUALITY_SETTINGS = ["auto", ...YOUTUBE_QUALITY_ITAGS] as const;

export function parseSoundCloudQuality(value: unknown): SoundCloudQuality | undefined {
  return SOUNDCLOUD_QUALITIES.find((quality) => quality === value);
}

export function parseYouTubeQuality(value: unknown): YouTubeQualityItag | undefined {
  return YOUTUBE_QUALITY_ITAGS.find((quality) => quality === value);
}
