import type { YouTubeConfig } from "../../config/youtube";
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
import { YouTubeUnsupportedCatalogOperationError } from "./errors";
import type { YtDlpExtractor } from "./extractor";
import {
  mapExtractionToTrack,
  mapYtmAlbumToAlbumDetail,
  mapYtmArtistToArtist,
  mapYtmSongToTrack,
  mapYtmSearchResults,
  mapYtmSearchSuggestions
} from "./mappers";
import type { YtMusicHelper } from "./ytmusic-helper";
import type { YtmAlbum, YtmArtist, YtmArtistTracksPage, YtmSearchItem } from "./types";

type CacheEntry<T> = { value: T; expiresAt: number };

export type ParsedYouTubeRef =
  | { type: "track"; id: string }
  | { type: "album"; id: string }
  | { type: "artist"; id: string }
  | { type: "playlist"; id: string };

export function normalizeYouTubeHostname(hostname: string) {
  return hostname.toLowerCase().replace(/^www\./, "");
}

export function isYouTubeHostname(hostname: string) {
  const host = normalizeYouTubeHostname(hostname);
  return host === "music.youtube.com";
}

function isYouTubeChannelId(id: string) {
  return /^UC[A-Za-z0-9_-]+$/.test(id);
}

function isYouTubeArtistAliasUrl(url: URL) {
  const host = normalizeYouTubeHostname(url.hostname);
  if (host !== "music.youtube.com") {
    return false;
  }

  const parts = url.pathname.split("/").filter(Boolean);
  const first = parts[0] ?? "";
  return first.startsWith("@");
}

export function parseYouTubeId(input: string):
  | { type: "track"; id: string }
  | { type: "album"; id: string }
  | { type: "artist"; id: string }
  | { type: "playlist"; id: string }
  | null {
  const trimmed = input.trim();

  if (/^[A-Za-z0-9_-]{11}$/.test(trimmed)) {
    return { type: "track", id: trimmed };
  }
  if (isYouTubeChannelId(trimmed)) {
    return { type: "artist", id: trimmed };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }

  const host = normalizeYouTubeHostname(url.hostname);
  if (!isYouTubeHostname(host)) {
    return null;
  }

  const videoId = url.searchParams.get("v");
  if (videoId) {
    return { type: "track", id: videoId };
  }

  const parts = url.pathname.split("/").filter(Boolean);
  if (parts[0] === "browse" && parts[1]) {
    if (isYouTubeChannelId(parts[1])) {
      return { type: "artist", id: parts[1] };
    }
    return { type: "album", id: parts[1] };
  }
  if (parts[0] === "channel" && parts[1]) {
    return { type: "artist", id: parts[1] };
  }
  if (parts[0] === "playlist") {
    const list = url.searchParams.get("list");
    return list ? { type: "playlist", id: list } : null;
  }

  return null;
}

function parseYouTubeArtistAliasUrl(input: string) {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }

  if (!isYouTubeArtistAliasUrl(url)) {
    return null;
  }

  return url.toString();
}

export class YouTubeMusicClient implements CatalogProviderClient {
  readonly provider = "youtube" as const;
  private readonly cache = new Map<string, CacheEntry<unknown>>();

  constructor(
    private readonly helper: YtMusicHelper,
    private readonly extractor: YtDlpExtractor,
    private readonly config: YouTubeConfig
  ) {}

  async searchSuggestion(query: string): Promise<SearchSuggestionsResult> {
    const items = await this.searchItems(query, 5);
    return mapYtmSearchSuggestions(items);
  }

  async searchResults(query: string, options?: { limit?: number }): Promise<SearchResultsResult> {
    const items = await this.searchItems(query, options?.limit ?? 20);
    return mapYtmSearchResults(items);
  }

  async getTrack(id: string): Promise<TrackDetail> {
    const extraction = await this.extractor.extract(id, this.config.preferredFormat);
    return mapExtractionToTrack(extraction);
  }

  async getTracks(ids: string[], _options?: CatalogBatchOptions): Promise<CatalogBatchResult<TrackDetail>> {
    const normalized = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    const settled = await Promise.allSettled(normalized.map((id) => this.getTrack(id)));
    const data = settled
      .filter((result): result is PromiseFulfilledResult<TrackDetail> => result.status === "fulfilled")
      .map((result) => result.value);
    const returnedIds = new Set(data.map((track) => track.ref.id));
    const missingIds = normalized.filter((id) => !returnedIds.has(id));
    return missingIds.length > 0 ? { data, missingIds } : { data };
  }

  async getAlbum(id: string): Promise<AlbumDetail> {
    return this.cached(`album:${id}`, async () => {
      const album = (await this.helper.getAlbum(id)) as YtmAlbum;
      return mapYtmAlbumToAlbumDetail(album, id);
    });
  }

  async getAlbums(ids: string[], options?: CatalogAlbumBatchOptions): Promise<CatalogBatchResult<AlbumDetail>> {
    if (options?.barcodeIds?.length) {
      throw new YouTubeUnsupportedCatalogOperationError("album barcode lookup");
    }
    const normalized = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    const settled = await Promise.allSettled(normalized.map((id) => this.getAlbum(id)));
    const data = settled
      .filter((result): result is PromiseFulfilledResult<AlbumDetail> => result.status === "fulfilled")
      .map((result) => result.value);
    const returnedIds = new Set(data.map((album) => album.ref.id));
    const missingIds = normalized.filter((id) => !returnedIds.has(id));
    return missingIds.length > 0 ? { data, missingIds } : { data };
  }

  async getAlbumTracks(id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    const album = await this.getAlbum(id);
    return { data: album.tracks ?? [] };
  }

  async getArtist(id: string): Promise<ArtistDetail> {
    return this.cached(`artist:${id}`, async () => {
      const artist = (await this.helper.getArtist(id)) as YtmArtist;
      return mapYtmArtistToArtist(artist, id);
    });
  }

  async getArtists(_ids: string[], _options?: CatalogBatchOptions): Promise<CatalogBatchResult<ArtistDetail>> {
    throw new YouTubeUnsupportedCatalogOperationError("artist detail batch");
  }

  async getArtistAlbums(id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<AlbumSummary[]>> {
    const artist = await this.getArtist(id);
    return { data: artist.albums ?? [] };
  }

  async getArtistTracks(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    const page = await this.helper.getArtistTracks(id, {
      cursor: options?.cursor,
      limit: options?.limit
    }) as YtmArtistTracksPage;
    const data = (page.results ?? [])
      .map(mapYtmSongToTrack)
      .filter((track): track is TrackSummary => Boolean(track));

    return page.nextCursor ? { data, page: { nextCursor: page.nextCursor } } : { data };
  }

  getArtistLikedTracks(_id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    throw new YouTubeUnsupportedCatalogOperationError("artist liked tracks");
  }

  getArtistFollowings(_id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<ArtistSummary[]>> {
    throw new YouTubeUnsupportedCatalogOperationError("artist followings");
  }

  getArtistReposts(_id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    throw new YouTubeUnsupportedCatalogOperationError("artist reposts");
  }

  getTrackRelated(_id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    throw new YouTubeUnsupportedCatalogOperationError("related tracks");
  }

  getArtistBiography(_id: string): Promise<ArtistBiography> {
    throw new YouTubeUnsupportedCatalogOperationError("artist biography");
  }

  async getPlaylist(id: string): Promise<PlaylistDetail> {
    return this.getAlbum(id);
  }

  getArtwork(_id: string): Promise<ArtworkSummary> {
    throw new YouTubeUnsupportedCatalogOperationError("artwork lookup");
  }

  getTrackLyrics(_id: string): Promise<TrackLyrics> {
    throw new YouTubeUnsupportedCatalogOperationError("track lyrics");
  }

  async resolveUrl(url: string): Promise<CatalogResolveResult> {
    let parsed = parseYouTubeId(url);
    const aliasUrl = parsed ? null : parseYouTubeArtistAliasUrl(url);
    if (!parsed && aliasUrl) {
      const handle = new URL(aliasUrl).pathname.split("/").filter(Boolean)[0] ?? "";
      const resolved = await this.helper.resolveArtistHandle(handle) as { channelId?: string | null };
      if (resolved.channelId && isYouTubeChannelId(resolved.channelId)) {
        parsed = { type: "artist", id: resolved.channelId };
      }
    }
    if (!parsed) {
      throw new YouTubeUnsupportedCatalogOperationError(`URL did not resolve to a supported YouTube Music item: ${url}`);
    }
    return {
      provider: "youtube",
      type: parsed.type,
      id: parsed.id
    };
  }

  private async searchItems(query: string, limit: number): Promise<YtmSearchItem[]> {
    return this.cached(`search:${limit}:${query.toLowerCase()}`, async () => {
      const data = (await this.helper.search(query, undefined, limit)) as YtmSearchItem[];
      return Array.isArray(data) ? data : [];
    });
  }

  private async cached<T>(key: string, factory: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const existing = this.cache.get(key);
    if (existing && existing.expiresAt > now) {
      return existing.value as T;
    }
    const value = await factory();
    this.cache.set(key, { value, expiresAt: now + this.config.metadataCacheTtlSeconds * 1000 });
    return value;
  }
}
