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
} from "../../types/media";
import type { SearchResultsResult, SearchSuggestionsResult } from "../../types/search";
import type {
  CatalogAlbumBatchOptions,
  CatalogBatchOptions,
  CatalogBatchResult,
  CatalogPageOptions,
  CatalogPageResult,
  CatalogProviderClient
} from "../contracts";
import { SoundCloudUnsupportedCatalogOperationError } from "./errors";
import type {
  SoundCloudPlaylist,
  SoundCloudPlaylistListResponse,
  SoundCloudRelatedTracksResponse,
  SoundCloudSearchQueriesResponse,
  SoundCloudResolveResponse,
  SoundCloudSearchResponse,
  SoundCloudLikesResponse,
  SoundCloudStreamResponse,
  SoundCloudTrack,
  SoundCloudTrackDownloadResponse,
  SoundCloudTrackListResponse,
  SoundCloudTracksResponse,
  SoundCloudTranscodingResponse,
  SoundCloudUser,
  SoundCloudUserListResponse
} from "./types";
import { SoundCloudHttpClient } from "./http";
import {
  mapSoundCloudUserToArtist,
  mapSoundCloudPlaylistToAlbum,
  mapSoundCloudPlaylistToAlbumDetail,
  mapSoundCloudSearchResults,
  mapSoundCloudSearchSuggestions,
  mapSoundCloudTrackToTrack
} from "./mappers";

function soundCloudCanonicalUrl(response: SoundCloudResolveResponse) {
  return "permalink_url" in response ? response.permalink_url ?? undefined : undefined;
}

export class SoundCloudClient implements CatalogProviderClient {
  readonly provider = "soundcloud" as const;

  constructor(private readonly http: SoundCloudHttpClient) {}

  async searchSuggestion(query: string): Promise<SearchSuggestionsResult> {
    const response = await this.searchQueries(query, 10);
    return mapSoundCloudSearchSuggestions(response);
  }

  async searchResults(
    query: string,
    options?: {
      limit?: number;
    }
  ): Promise<SearchResultsResult> {
    const response = await this.search(query, options?.limit ?? 20);
    return mapSoundCloudSearchResults(response);
  }

  async getTrack(id: string): Promise<TrackDetail> {
    const track = await this.getTrackPayload(id);
    return mapSoundCloudTrackToTrack(track);
  }

  async getTracks(ids: string[], _options?: CatalogBatchOptions): Promise<CatalogBatchResult<TrackDetail>> {
    const normalizedIds = this.normalizeIds(ids);
    const tracks = await this.getTrackPayloads(normalizedIds);
    const data = tracks.map(mapSoundCloudTrackToTrack);
    return this.catalogBatch(data, normalizedIds);
  }

  async getTrackPayload(id: string) {
    const response = await this.http.get<SoundCloudTracksResponse>("tracks", {
      ids: id
    });
    const track = response[0];
    if (!track) {
      throw new SoundCloudUnsupportedCatalogOperationError(`track not found: ${id}`);
    }

    return track;
  }

  async getTrackPayloads(ids: string[]) {
    const normalizedIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    if (normalizedIds.length === 0) {
      return [];
    }

    const chunks: string[][] = [];
    for (let index = 0; index < normalizedIds.length; index += 50) {
      chunks.push(normalizedIds.slice(index, index + 50));
    }

    const tracks: SoundCloudTrack[] = [];
    for (const chunk of chunks) {
      tracks.push(...await this.http.get<SoundCloudTracksResponse>("tracks", {
        ids: chunk.join(",")
      }));
    }

    return this.orderTracksByIds(tracks, normalizedIds);
  }

  async resolveTrackInput(input: string) {
    if (/^\d+$/.test(input.trim())) {
      return this.getTrackPayload(input.trim());
    }

    const response = await this.resolveInput(input);

    if (response.kind !== "track" || typeof response.id !== "number") {
      throw new SoundCloudUnsupportedCatalogOperationError(`track URL did not resolve to a SoundCloud track: ${input}`);
    }

    return response;
  }

  resolveInput(input: string) {
    return this.http.get<SoundCloudResolveResponse>("resolve", {
      url: input
    });
  }

  resolveTranscodingUrl(url: string, trackAuthorization?: string) {
    return this.http.get<SoundCloudTranscodingResponse>(url, {
      track_authorization: trackAuthorization
    });
  }

  getTrackOriginalDownload(id: string) {
    return this.http.get<SoundCloudTrackDownloadResponse>(`tracks/${id}/download`, undefined, { authenticated: true });
  }

  getArtwork(_id: string): Promise<ArtworkSummary> {
    throw new SoundCloudUnsupportedCatalogOperationError("artwork lookup");
  }

  async getArtist(id: string): Promise<ArtistDetail> {
    const user = await this.http.get<SoundCloudUser>(`users/${id}`);
    return mapSoundCloudUserToArtist(user);
  }

  getArtists(_ids: string[], _options?: CatalogBatchOptions): Promise<CatalogBatchResult<ArtistDetail>> {
    throw new SoundCloudUnsupportedCatalogOperationError("artist detail batch");
  }

  async getArtistAlbums(id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<AlbumSummary[]>> {
    const response = await this.http.get<SoundCloudPlaylistListResponse>(`users/${id}/playlists_without_albums`, {
      representation: "mini",
      limit: 50,
      offset: 0,
      linked_partitioning: 1
    });

    return { data: (response.collection ?? []).map(mapSoundCloudPlaylistToAlbum) };
  }

  async getArtistTracks(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    const response = await this.http.get<SoundCloudTrackListResponse>(`users/${id}/tracks`, {
      representation: "",
      limit: this.pageLimit(options),
      offset: this.pageOffset(options),
      linked_partitioning: 1
    });

    return {
      data: (response.collection ?? []).map(mapSoundCloudTrackToTrack),
      page: this.soundCloudPage(response.next_href)
    };
  }

  async getArtistLikedTracks(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    const response = await this.http.get<SoundCloudLikesResponse>(`users/${id}/likes`, {
      limit: this.pageLimit(options),
      offset: this.pageOffset(options),
      linked_partitioning: 1
    });

    return {
      data: (response.collection ?? [])
        .map((item) => item.track)
        .filter((track): track is NonNullable<typeof track> => Boolean(track))
        .map(mapSoundCloudTrackToTrack),
      page: this.soundCloudPage(response.next_href)
    };
  }

  async getArtistFollowings(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<ArtistSummary[]>> {
    const response = await this.http.get<SoundCloudUserListResponse>(`users/${id}/followings`, {
      limit: this.pageLimit(options),
      offset: this.pageOffset(options),
      linked_partitioning: 1
    });

    return {
      data: (response.collection ?? []).map(mapSoundCloudUserToArtist),
      page: this.soundCloudPage(response.next_href)
    };
  }

  async getArtistReposts(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    const response = await this.http.get<SoundCloudStreamResponse>(`stream/users/${id}`, {
      limit: this.pageLimit(options),
      offset: this.pageOffset(options),
      linked_partitioning: 1
    });

    return {
      data: (response.collection ?? [])
        .filter((item) => item.type === "track-repost")
        .map((item) => item.track)
        .filter((track): track is NonNullable<typeof track> => Boolean(track))
        .map(mapSoundCloudTrackToTrack),
      page: this.soundCloudPage(response.next_href)
    };
  }

  getArtistBiography(_id: string): Promise<ArtistBiography> {
    throw new SoundCloudUnsupportedCatalogOperationError("artist biography");
  }

  async getAlbum(id: string): Promise<AlbumDetail> {
    const playlist = await this.getPlaylistPayload(id);
    const tracks = await this.hydratePlaylistTracks(playlist.tracks ?? []);
    return mapSoundCloudPlaylistToAlbumDetail({ ...playlist, tracks });
  }

  async getAlbums(ids: string[], options?: CatalogAlbumBatchOptions): Promise<CatalogBatchResult<AlbumDetail>> {
    if (options?.barcodeIds?.length) {
      throw new SoundCloudUnsupportedCatalogOperationError("album barcode lookup");
    }

    const normalizedIds = this.normalizeIds(ids);
    const settled = await Promise.allSettled(normalizedIds.map((id) => this.getAlbum(id)));
    const data = settled
      .filter((result): result is PromiseFulfilledResult<AlbumDetail> => result.status === "fulfilled")
      .map((result) => result.value);

    return this.catalogBatch(data, normalizedIds);
  }

  async getPlaylist(id: string): Promise<PlaylistDetail> {
    return this.getAlbum(id);
  }

  async getAlbumTracks(id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    const playlist = await this.getPlaylistPayload(id);
    const tracks = await this.hydratePlaylistTracks(playlist.tracks ?? []);
    return { data: tracks.map(mapSoundCloudTrackToTrack) };
  }

  getTrackLyrics(_id: string): Promise<TrackLyrics> {
    throw new SoundCloudUnsupportedCatalogOperationError("track lyrics");
  }

  async getTrackRelated(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    const response = await this.http.get<SoundCloudRelatedTracksResponse>(`tracks/${id}/related`, {
      limit: this.pageLimit(options),
      offset: this.pageOffset(options),
      linked_partitioning: 1,
      user_id: this.randomUserId()
    });

    return {
      data: (response.collection ?? []).map(mapSoundCloudTrackToTrack),
      page: this.soundCloudPage(response.next_href)
    };
  }

  async resolveUrl(url: string): Promise<CatalogResolveResult> {
    const response = await this.resolveInput(url);
    if (response.kind === "track" && typeof response.id === "number") {
      return {
        provider: "soundcloud",
        type: "track",
        id: String(response.id),
        canonicalUrl: soundCloudCanonicalUrl(response)
      };
    }

    if (response.kind === "playlist" && typeof response.id === "number") {
      return {
        provider: "soundcloud",
        type: "playlist",
        id: String(response.id),
        canonicalUrl: soundCloudCanonicalUrl(response)
      };
    }

    if (response.kind === "user" && typeof response.id === "number") {
      return {
        provider: "soundcloud",
        type: "artist",
        id: String(response.id),
        canonicalUrl: soundCloudCanonicalUrl(response)
      };
    }

    throw new SoundCloudUnsupportedCatalogOperationError(`URL did not resolve to a supported SoundCloud catalog item: ${url}`);
  }

  private search(query: string, limit: number) {
    return this.http.get<SoundCloudSearchResponse>("search", {
      q: query,
      facet: "model",
      limit,
      offset: 0,
      linked_partitioning: 1,
      user_id: this.randomUserId()
    });
  }

  private searchQueries(query: string, limit: number) {
    return this.http.get<SoundCloudSearchQueriesResponse>("search/queries", {
      q: query,
      limit,
      offset: 0,
      linked_partitioning: 1
    });
  }

  private getPlaylistPayload(id: string) {
    return this.http.get<SoundCloudPlaylist>(`playlists/${id}`, {
      representation: "full"
    });
  }

  private async hydratePlaylistTracks(embeddedTracks: SoundCloudTrack[]) {
    if (embeddedTracks.length === 0) {
      return [];
    }

    const ids = embeddedTracks.map((track) => String(track.id));
    try {
      const hydrated = await this.getTrackPayloads(ids);
      const byId = new Map(hydrated.map((track) => [String(track.id), track]));
      return ids
        .map((id, index) => byId.get(id) ?? embeddedTracks[index])
        .filter((track): track is SoundCloudTrack => Boolean(track?.title?.trim()));
    } catch {
      return embeddedTracks.filter((track) => Boolean(track.title?.trim()));
    }
  }

  private orderTracksByIds(tracks: SoundCloudTrack[], ids: string[]) {
    const byId = new Map(tracks.map((track) => [String(track.id), track]));
    return ids
      .map((id) => byId.get(id))
      .filter((track): track is SoundCloudTrack => Boolean(track));
  }

  private catalogBatch<TData extends { ref: { id: string } }>(
    data: TData[],
    requestedIds: string[]
  ): CatalogBatchResult<TData> {
    const returnedIds = new Set(data.map((item) => item.ref.id));
    const missingIds = requestedIds.filter((id) => !returnedIds.has(id));
    return missingIds.length > 0 ? { data, missingIds } : { data };
  }

  private normalizeIds(ids: string[]) {
    return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  }

  private pageLimit(options: CatalogPageOptions | undefined) {
    return options?.limit && options.limit > 0 ? Math.min(Math.floor(options.limit), 100) : 20;
  }

  private pageOffset(options: CatalogPageOptions | undefined) {
    return options?.cursor?.trim() || 0;
  }

  private soundCloudPage(nextHref: string | null | undefined) {
    if (!nextHref) {
      return undefined;
    }

    try {
      const nextUrl = new URL(nextHref);
      const nextOffset = nextUrl.searchParams.get("offset");
      return nextOffset ? { nextCursor: nextOffset } : undefined;
    } catch {
      return undefined;
    }
  }

  private randomUserId() {
    const part = () => Math.floor(100000 + Math.random() * 900000);
    return `${part()}-${part()}-${part()}-${part()}`;
  }
}
