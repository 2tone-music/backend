import type { YouTubePreferredFormat } from "../../config/youtube";

export type YouTubeAudioFormat = YouTubePreferredFormat;

export const YOUTUBE_QUALITY_ITAGS = ["251", "140", "250", "249"] as const;
export type YouTubeQualityItag = (typeof YOUTUBE_QUALITY_ITAGS)[number];

export type YouTubeAudioStreamOption = {

  itag: string;

  codec: string;

  container: string;
  bitrateKbps?: number;
  sampleRateHz?: number;
  filesize?: number;
};

export type YouTubeExtraction = {
  videoId: string;
  title: string;
  artists: string[];

  artistChannelId?: string;
  album?: string;
  durationSeconds?: number;
  thumbnailUrl?: string;
  format: YouTubeAudioFormat;

  streamUrl: string;

  httpHeaders: Record<string, string>;
  ext: string;
  acodec: string;
  mimeType: string;
  bitrateKbps?: number;
  filesize?: number;

  audioOptions: YouTubeAudioStreamOption[];

  expiresAtMs: number;
};

export type YtmThumbnail = {
  url: string;
  width?: number;
  height?: number;
};

export type YtmNamedRef = {
  name: string;
  id?: string | null;
};

export type YtmSearchItem = {
  category?: string;
  resultType?: string;
  videoId?: string | null;
  browseId?: string | null;
  playlistId?: string | null;
  title?: string;
  name?: string;
  artist?: string;
  artists?: YtmNamedRef[];
  album?: YtmNamedRef | null;
  duration?: string | null;
  duration_seconds?: number | null;
  thumbnails?: YtmThumbnail[];
  isExplicit?: boolean;
  year?: string | null;
  type?: string | null;
};

export type YtmAlbumTrack = {
  videoId?: string | null;
  title?: string;
  artists?: YtmNamedRef[];
  album?: string | null;
  duration_seconds?: number | null;
  thumbnails?: YtmThumbnail[];
  isExplicit?: boolean;
  trackNumber?: number | null;
};

export type YtmAlbum = {
  title?: string;
  type?: string | null;
  year?: string | null;
  artists?: YtmNamedRef[];
  thumbnails?: YtmThumbnail[];
  trackCount?: number | null;
  duration_seconds?: number | null;
  audioPlaylistId?: string | null;
  tracks?: YtmAlbumTrack[];
};

export type YtmArtistSection = {
  browseId?: string | null;
  results?: YtmSearchItem[];
};

export type YtmArtist = {
  name?: string;
  description?: string | null;
  channelId?: string | null;
  subscribers?: string | null;
  thumbnails?: YtmThumbnail[];
  songs?: YtmArtistSection;
  albums?: YtmArtistSection;
  singles?: YtmArtistSection;
};

export type YtmArtistTracksPage = {
  results?: YtmSearchItem[];
  nextCursor?: string | null;
};

export type YtmHelperRequest = {
  id: string;
  op: "search" | "get_album" | "get_artist" | "get_artist_tracks" | "resolve_artist_handle";
  args: Record<string, unknown>;
};

export type YtmHelperResponse =
  | { id: string; ok: true; data: unknown }
  | { id: string; ok: false; error: string };
