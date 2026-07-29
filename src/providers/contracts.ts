import type {
  AlbumDetail,
  AlbumSummary,
  ArtistBiography,
  ArtistDetail,
  ArtistSummary,
  ArtworkSummary,
  CatalogResolveResult,
  PlaylistDetail,
  TrackDetail,
  TrackLyrics,
  TrackSummary
} from "../types/media";
import type { SearchResultsResult, SearchSuggestionsResult } from "../types/search";
import type { ProviderName } from "./types";

export type CatalogPageOptions = {
  cursor?: string;
  include?: string[];
  limit?: number;
};

export type CatalogBatchOptions = {
  include?: string[];
};

export type CatalogAlbumBatchOptions = CatalogBatchOptions & {
  barcodeIds?: string[];
};

export type CatalogPageResult<TData> = {
  data: TData;
  page?: {
    nextCursor?: string;
  };
};

export type CatalogBatchResult<TData> = {
  data: TData[];
  missingIds?: string[];
};

export interface CatalogProviderClient {
  readonly provider: ProviderName;
  searchSuggestion(query: string, explicit?: boolean): Promise<SearchSuggestionsResult>;
  searchResults(
    query: string,
    options?: {
      explicit?: boolean;
      countryCode?: string;
      limit?: number;
    }
  ): Promise<SearchResultsResult>;
  getArtwork(id: string): Promise<ArtworkSummary>;
  getArtist(id: string): Promise<ArtistDetail>;
  getArtists(ids: string[], options?: CatalogBatchOptions): Promise<CatalogBatchResult<ArtistDetail>>;
  getArtistAlbums(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<AlbumSummary[]>>;
  getArtistTracks(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>>;
  getArtistLikedTracks(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>>;
  getArtistFollowings(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<ArtistSummary[]>>;
  getArtistReposts(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>>;
  getArtistBiography(id: string): Promise<ArtistBiography>;
  getAlbum(id: string): Promise<AlbumDetail>;
  getAlbums(ids: string[], options?: CatalogAlbumBatchOptions): Promise<CatalogBatchResult<AlbumDetail>>;
  getAlbumTracks(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>>;
  getPlaylist(id: string): Promise<PlaylistDetail>;
  getTrack(id: string): Promise<TrackDetail>;
  getTracks(ids: string[], options?: CatalogBatchOptions): Promise<CatalogBatchResult<TrackDetail>>;
  getTrackRelated(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>>;
  getTrackLyrics(id: string): Promise<TrackLyrics>;
  resolveUrl(url: string): Promise<CatalogResolveResult>;
}
