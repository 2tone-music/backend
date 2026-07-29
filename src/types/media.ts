export type ProviderName = "tidal" | "soundcloud" | "youtube";

export type ProviderRef = {
  provider: ProviderName;
  id: string;
  url?: string;
};

export type PlatformName = ProviderName;
export type PlatformRef = ProviderRef;

export type CatalogPage = {
  nextCursor?: string;
};

export type CatalogItemResponse<TData> = {
  provider: ProviderName;
  id: string;
  data: TData;
  page?: CatalogPage;
};

export type CatalogQueryResponse<TData> = {
  provider: ProviderName;
  query: string;
  data: TData;
};

export type CatalogResolveResult = {
  provider: ProviderName;
  type: "track" | "album" | "artist" | "playlist";
  id: string;
  canonicalUrl?: string;
};

export type ImageRef = {
  url?: string;
  artworkId?: string;
  width?: number;
  height?: number;
};

export type ExternalLink = {
  url: string;
  label?: string;
  type?: string;
};

export type MediaStats = {
  plays?: number;
  likes?: number;
  reposts?: number;
  comments?: number;
  followers?: number;
};

export type ArtworkVariant = {
  url: string;
  width?: number;
  height?: number;
};

export type ArtworkVisualMetadata = {
  selectedPaletteColor?: string;
  blurHash?: string;
  status?: string;
};

export type ArtworkSummary = {
  ref: ProviderRef;
  mediaType?: string;
  image?: ImageRef;
  variants?: ArtworkVariant[];
  visualMetadata?: ArtworkVisualMetadata;
};

export type ArtistSummary = {
  ref: ProviderRef;
  name: string;
  image?: ImageRef;
  handle?: string;
  description?: string;
  location?: string;
  popularity?: number;
  stats?: MediaStats;
  spotlighted?: boolean;
  contributionsEnabled?: boolean;
  externalLinks?: ExternalLink[];
};

export type ArtistBiography = {
  artistId: string;
  text: string;
  summary?: string;
};

export type ArtistDetail = ArtistSummary & {
  biography?: ArtistBiography;
  albums?: AlbumSummary[];
  tracks?: TrackSummary[];
};

export type AlbumType =
  | "album"
  | "single"
  | "ep"
  | "compilation"
  | "live"
  | "unknown";

export type AlbumSummary = {
  ref: ProviderRef;
  title: string;
  image?: ImageRef;
  artists?: ArtistSummary[];
  albumType?: AlbumType;
  releaseDate?: string;
  popularity?: number;
  stats?: MediaStats;
  explicit?: boolean;
  barcodeId?: string;
  numberOfVolumes?: number;
  numberOfItems?: number;
  durationMs?: number;
  copyright?: string;
  description?: string;
  genre?: string;
  accessType?: string;
  availability?: string[];
  mediaTags?: string[];
  externalLinks?: ExternalLink[];
};

export type TrackSummary = {
  ref: ProviderRef;
  title: string;
  artists?: ArtistSummary[];
  album?: AlbumSummary;
  durationMs?: number;
  explicit?: boolean;
  image?: ImageRef;
  popularity?: number;
  stats?: MediaStats;
  trackNumber?: number;
  volumeNumber?: number;
  discNumber?: number;
  version?: string;
  description?: string;
  releaseDate?: string;
  genre?: string;
  isrc?: string;
  copyright?: string;
  bpm?: number;
  key?: string;
  keyScale?: string;
  accessType?: string;
  availability?: string[];
  mediaTags?: string[];
  externalLinks?: ExternalLink[];
  createdAt?: string;
};

export type AlbumDetail = AlbumSummary & {
  tracks?: TrackSummary[];
};

export type PlaylistSummary = AlbumSummary;

export type PlaylistDetail = AlbumDetail;

export type TrackLyrics = {
  trackId: string;
  text: string;
  subtitles?: string;
  source?: "provider" | "lrclib";
  synced?: boolean;
};

export type TrackDetail = TrackSummary & {
  lyrics?: TrackLyrics;
};
