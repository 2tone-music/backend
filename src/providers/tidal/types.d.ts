export type TidalSearchSuggestionResponse = unknown;
export type TidalSearchResultsResponse = unknown;
export type TidalArtworkResponse = {
  data?: {
    id: string;
    type: "artworks";
    attributes?: {
      mediaType?: string;
      files?: Array<{
        href?: string;
        meta?: {
          width?: number;
          height?: number;
        };
      }>;
      visualMetadata?: {
        selectedPaletteColor?: string;
        blurHash?: string;
        status?: string;
      };
    };
    links?: Record<string, unknown>;
    relationships?: Record<string, unknown>;
  } | null;
  links?: Record<string, unknown>;
  included?: unknown[];
};
export type TidalArtistResponse = unknown;
export type TidalArtistAlbumsResponse = unknown;
export type TidalArtistTracksResponse = unknown;
export type TidalArtistBiographyResponse = unknown;
export type TidalAlbumResponse = unknown;
export type TidalAlbumTracksResponse = unknown;
export type TidalTrackResponse = unknown;
export type TidalTrackLyricsResponse = unknown;

export type TidalTrackManifestType = "HLS" | "MPEG_DASH";
export type TidalTrackManifestFormat = "HEAACV1" | "AACLC" | "FLAC" | "FLAC_HIRES" | "EAC3_JOC";
export type TidalTrackManifestUriScheme = "HTTPS" | "DATA";
export type TidalTrackManifestUsage = "PLAYBACK" | "DOWNLOAD";
export type TidalTrackPresentation = "FULL" | "PREVIEW";
export type TidalTrackManifestPreviewReason =
  | "FULL_REQUIRES_SUBSCRIPTION"
  | "FULL_REQUIRES_PURCHASE"
  | "FULL_REQUIRES_HIGHER_ACCESS_TIER";

export type TidalTrackManifestAttributes = {
  albumAudioNormalizationData?: unknown;
  drmData?: unknown;
  formats?: TidalTrackManifestFormat[];
  hash?: string;
  previewReason?: TidalTrackManifestPreviewReason;
  trackAudioNormalizationData?: unknown;
  trackPresentation?: TidalTrackPresentation;
  uri?: string;
};

export type TidalTrackManifestDocument = {
  data: {
    id: string;
    type: string;
    attributes?: TidalTrackManifestAttributes;
  };
  included?: unknown[];
  links?: Record<string, unknown>;
};
