import { runtimeConfig } from "../../config";
import { logger } from "../../lib/logger";
import type {
  AlbumDetail,
  AlbumSummary,
  ArtistBiography,
  ArtistDetail,
  ArtistSummary,
  ArtworkSummary,
  CatalogResolveResult,
  ImageRef,
  PlaylistDetail,
  TrackDetail,
  TrackLyrics,
  TrackSummary
} from "../../types/media";
import type { SearchHit, SearchResultsResult, SearchSuggestionsResult } from "../../types/search";
import { ProviderUnsupportedCatalogOperationError } from "../errors";
import type {
  CatalogAlbumBatchOptions,
  CatalogBatchOptions,
  CatalogBatchResult,
  CatalogPageOptions,
  CatalogPageResult
} from "../contracts";
import {
  getTidalSearchResultsAlbumResources,
  getTidalSearchResultsArtistResources,
  getTidalSearchResultsTopHitResources,
  getTidalSearchResultsTrackResources,
  getTidalIncludedIndex,
  getTidalRelationshipSelfLink,
  getTidalSearchSuggestionDirectHitResources,
  mapTidalSearchResults,
  mapTidalAlbumResource,
  mapTidalArtistResource,
  mapTidalArtworkResource,
  mapTidalSearchHitResource,
  mapTidalSearchSuggestions,
  mapTidalTrackResource,
  type TidalJsonApiIdentifier,
  type TidalJsonApiResource
} from "./mappers";
import { TidalHttpClient } from "./http";
import type {
  TidalArtworkResponse,
  TidalSearchResultsResponse,
  TidalSearchSuggestionResponse,
} from "./types";

type TidalJsonApiDocument = {
  data?: TidalJsonApiResource | TidalJsonApiResource[] | null;
  included?: TidalJsonApiResource[];
  links?: Record<string, unknown>;
};

type TidalV1Artist = {
  id?: number | string;
  name?: string;
  picture?: string | null;
  handle?: string | null;
};

type TidalV1Album = {
  id?: number | string;
  title?: string;
  cover?: string | null;
  url?: string;
  numberOfTracks?: number;
  numberOfVolumes?: number;
  releaseDate?: string;
  copyright?: string;
  type?: string;
  explicit?: boolean;
  artists?: TidalV1Artist[];
  mediaMetadata?: {
    tags?: string[];
  };
};

type TidalV1AlbumTrack = {
  id?: number | string;
  title?: string;
  duration?: number;
  version?: string | null;
  url?: string;
  artists?: TidalV1Artist[];
  album?: TidalV1Album;
  explicit?: boolean;
  popularity?: number;
  trackNumber?: number;
  volumeNumber?: number;
  discNumber?: number;
  streamStartDate?: string;
  accessType?: string;
  mediaMetadata?: {
    tags?: string[];
  };
};

type TidalV1AlbumPage = {
  rows?: Array<{
    modules?: Array<{
      type?: string;
      album?: TidalV1Album;
      pagedList?: {
        items?: Array<{
          type?: string;
          item?: TidalV1AlbumTrack;
        }>;
      };
    }>;
  }>;
};

type SearchResultsLimitOptions = {
  topHits?: number;
  tracks?: number;
  albums?: number;
  artists?: number;
};

const TIDAL_ARTIST_BATCH_INCLUDES = new Set(["profileArt", "albums", "tracks", "biography"]);
const TIDAL_ALBUM_BATCH_INCLUDES = new Set(["albumStatistics", "artists", "coverArt", "genres", "items", "owners", "priceConfig", "providers", "replacement", "shares", "similarAlbums", "suggestedCoverArts", "usageRules"]);
const TIDAL_TRACK_BATCH_INCLUDES = new Set(["albums", "albums.coverArt", "artists", "credits", "download", "genres", "lyrics", "metadataStatus", "owners", "priceConfig", "providers", "radio", "replacement", "shares", "similarTracks", "sourceFile", "suggestedTracks", "trackStatistics", "usageRules"]);

function hasRenderableImage(image: ImageRef | undefined) {
  return Boolean(image?.url);
}

function normalizeIncludes(input: string[] | undefined, fallback: string[], supported: Set<string>) {
  const includes = (input?.length ? input : fallback)
    .map((item) => item.trim())
    .filter((item) => supported.has(item));

  return [...new Set(includes)];
}

function resolveTidalUrl(input: string): CatalogResolveResult {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Invalid TIDAL URL");
  }

  const hostname = url.hostname.toLowerCase();
  if (hostname !== "tidal.com" && !hostname.endsWith(".tidal.com")) {
    throw new Error("URL is not a TIDAL URL");
  }

  const parts = url.pathname.split("/").filter(Boolean);
  const browseOffset = parts[0]?.toLowerCase() === "browse" ? 1 : 0;
  const kind = parts[browseOffset]?.toLowerCase();
  const id = parts[browseOffset + 1];

  if (
    (kind !== "track" && kind !== "album" && kind !== "artist" && kind !== "playlist")
    || !id
  ) {
    throw new Error("Unsupported TIDAL catalog URL");
  }

  return {
    provider: "tidal",
    type: kind,
    id,
    canonicalUrl: `https://tidal.com/${kind}/${id}`
  };
}

export class TidalClient {
  readonly provider = "tidal" as const;

  constructor(private readonly http: TidalHttpClient) {}

  async searchSuggestion(query: string, explicit = true, countryCode = runtimeConfig.countryCode) {
    const response = await this.http.get<TidalSearchSuggestionResponse>(
      `searchSuggestions/${query}`,
      {
        explicitFilter: explicit ? "INCLUDE" : "EXCLUDE",
        countryCode,
        include: "directHits"
      },
      { auth: "browse" }
    );

    const mapped = mapTidalSearchSuggestions(response);
    const rawDirectHits = getTidalSearchSuggestionDirectHitResources(response);

    const directHits = await Promise.all(
      rawDirectHits.map(async (resource, index) => {
        const current = mapped.directHits[index] ?? mapTidalSearchHitResource(resource);
        if (!current) {
          return null;
        }

        return this.enrichSearchHitSafe(current, resource, "searchSuggestion");
      })
    );

    return {
      suggestions: mapped.suggestions,
      directHits: directHits.filter((value): value is SearchSuggestionsResult["directHits"][number] => Boolean(value))
    };
  }

  async searchResults(
    query: string,
    options?: {
      explicit?: boolean;
      countryCode?: string;
      limit?: number;
    }
  ): Promise<SearchResultsResult> {
    const response = await this.http.get<TidalSearchResultsResponse>(
      `searchResults/${encodeURIComponent(query)}`,
      {
        explicitFilter: options?.explicit === false ? "EXCLUDE" : "INCLUDE",
        countryCode: options?.countryCode ?? runtimeConfig.countryCode,
        include: ["topHits", "tracks", "albums", "artists"]
      },
      { auth: "browse" }
    );

    const mapped = mapTidalSearchResults(response);
    const topHitResources = getTidalSearchResultsTopHitResources(response);
    const trackResources = getTidalSearchResultsTrackResources(response);
    const albumResources = getTidalSearchResultsAlbumResources(response);
    const artistResources = getTidalSearchResultsArtistResources(response);

    const [topHits, tracks, albums, artists] = await Promise.all([
      Promise.all(
        topHitResources.map(async (resource, index) => {
          const current = mapped.topHits[index] ?? mapTidalSearchHitResource(resource);
          if (!current) {
            return null;
          }

          return this.enrichSearchHitSafe(current, resource, "searchResults.topHits");
        })
      ),
      Promise.all(
        trackResources.map((resource, index) =>
          this.enrichTrackSafe(
            mapped.tracks[index] ?? mapTidalTrackResource(resource),
            resource,
            "searchResults.tracks"
          )
        )
      ),
      Promise.all(
        albumResources.map((resource, index) =>
          this.enrichAlbumSafe(
            mapped.albums[index] ?? mapTidalAlbumResource(resource),
            resource,
            "searchResults.albums"
          )
        )
      ),
      Promise.all(
        artistResources.map((resource, index) =>
          this.enrichArtistSafe(
            mapped.artists[index] ?? mapTidalArtistResource(resource),
            resource,
            "searchResults.artists"
          )
        )
      )
    ]);

    const hydratedTopHits = await Promise.all(
      topHits
        .filter((value): value is SearchHit => Boolean(value))
        .map((hit) => this.hydrateSparseTopHitSafe(hit, "searchResults.topHits.hydration"))
    );
    const hydratedTracks = await Promise.all(
      tracks.map((track) => this.hydrateSparseTrackSafe(track, "searchResults.tracks.hydration"))
    );

    return this.applySearchResultsLimit(
      {
        topHits: hydratedTopHits,
        tracks: hydratedTracks,
        albums,
        artists
      },
      options?.limit
        ? {
            topHits: options.limit,
            tracks: options.limit,
            albums: options.limit,
            artists: options.limit
          }
        : undefined
    );
  }

  async getArtwork(
    id: string
  ): Promise<ArtworkSummary> {
    const response = await this.http.get<TidalArtworkResponse>(
      `artworks/${encodeURIComponent(id)}`,
      undefined,
      { auth: "browse" }
    );

    const document = response as TidalJsonApiDocument;
    const resource = this.resolveDocumentResources(document)[0];
    if (!resource) {
      throw new Error("Artwork not found");
    }

    return mapTidalArtworkResource(resource);
  }

  async getArtist(id: string): Promise<ArtistDetail> {
    const document = await this.fetchDocument(
      `artists/${encodeURIComponent(id)}`,
      {
        collapseBy: "NONE",
        include: ["profileArt", "albums", "tracks", "biography"]
      }
    );
    const resource = this.requireFirstResource(document, "Artist not found");
    const index = getTidalIncludedIndex(document);
    const artist = await this.enrichArtist(mapTidalArtistResource(resource, index), resource);
    const albumResources = this.resolveIncludedResourcesByType(document, "albums");
    const trackResources = this.resolveIncludedResourcesByType(document, "tracks");
    const [albums, tracks] = await Promise.all([
      Promise.all(
        albumResources.map((albumResource) =>
          this.enrichAlbum(mapTidalAlbumResource(albumResource, index), albumResource)
        )
      ),
      Promise.all(
        trackResources.map((trackResource) =>
          this.enrichTrack(mapTidalTrackResource(trackResource, index), trackResource)
        )
      )
    ]);
    const biographyResource = this.resolveIncludedResourcesByType(document, "artistBiographies")[0];

    return {
      ...artist,
      albums: albums.length > 0 ? albums : undefined,
      tracks: tracks.length > 0 ? tracks : undefined,
      biography: biographyResource
        ? {
            artistId: id,
            text: this.getTextAttribute(biographyResource, ["text", "body", "content", "biography", "description"]),
            summary: this.getOptionalTextAttribute(biographyResource, ["summary", "excerpt"])
          }
      : undefined
    };
  }

  async getArtists(ids: string[], options?: CatalogBatchOptions): Promise<CatalogBatchResult<ArtistDetail>> {
    const normalizedIds = this.normalizeIds(ids);
    if (normalizedIds.length === 0) {
      return { data: [] };
    }

    const include = normalizeIncludes(
      options?.include,
      ["profileArt", "albums", "tracks", "biography"],
      TIDAL_ARTIST_BATCH_INCLUDES
    );
    const document = await this.fetchDocument(
      "artists",
      {
        collapseBy: "NONE",
        countryCode: runtimeConfig.countryCode,
        include,
        "filter[id]": normalizedIds
      }
    );
    const index = getTidalIncludedIndex(document);
    const resources = this.resolveDocumentResources(document).filter((resource) => resource.type === "artists");
    const data = await Promise.all(resources.map(async (resource) => {
      const artist = await this.enrichArtist(mapTidalArtistResource(resource, index), resource);
      const albumResources = this.getRelatedIncludedResources(resource, index, "albums");
      const trackResources = this.getRelatedIncludedResources(resource, index, "tracks");
      const biographyResource = this.getRelatedIncludedResources(resource, index, "biography")[0];
      const [albums, tracks] = await Promise.all([
        Promise.all(albumResources.map((albumResource) =>
          this.enrichAlbum(mapTidalAlbumResource(albumResource, index), albumResource)
        )),
        Promise.all(trackResources.map((trackResource) =>
          this.enrichTrack(mapTidalTrackResource(trackResource, index), trackResource)
        ))
      ]);

      return {
        ...artist,
        albums: albums.length > 0 ? albums : undefined,
        tracks: tracks.length > 0 ? tracks : undefined,
        biography: biographyResource
          ? this.mapBiographyResource(resource.id, biographyResource)
          : undefined
      };
    }));

    return this.catalogBatch(data, normalizedIds);
  }

  async getArtistAlbums(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<AlbumSummary[]>> {
    const document = await this.fetchDocument(
      `artists/${encodeURIComponent(id)}/relationships/albums`,
      { include: ["albums"], "page[cursor]": options?.cursor }
    );
    const resources = this.resolveDocumentResources(document).filter((resource) => resource.type === "albums");

    if (options?.include?.length) {
      const ids = resources.map((resource) => resource.id);
      const hydrated = await this.getAlbums(ids, { include: options.include });
      return this.catalogPage(this.orderByRequestedIds(hydrated.data, ids), document);
    }

    const data = await Promise.all(resources.map((resource) => this.enrichAlbum(mapTidalAlbumResource(resource, getTidalIncludedIndex(document)), resource)));
    return this.catalogPage(data, document);
  }

  async getArtistTracks(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    const document = await this.fetchDocument(
      `artists/${encodeURIComponent(id)}/relationships/tracks`,
      {
        collapseBy: "NONE",
        include: ["tracks"],
        "page[cursor]": options?.cursor
      }
    );
    const resources = this.resolveDocumentResources(document).filter((resource) => resource.type === "tracks");

    if (options?.include?.length) {
      const ids = resources.map((resource) => resource.id);
      const hydrated = await this.getTracks(ids, { include: options.include });
      return this.catalogPage(this.orderByRequestedIds(hydrated.data, ids), document);
    }

    const data = await Promise.all(resources.map((resource) => this.enrichTrack(mapTidalTrackResource(resource, getTidalIncludedIndex(document)), resource)));
    return this.catalogPage(data, document);
  }

  getArtistLikedTracks(_id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    throw new ProviderUnsupportedCatalogOperationError("tidal", "artist liked tracks");
  }

  getArtistFollowings(_id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<ArtistSummary[]>> {
    throw new ProviderUnsupportedCatalogOperationError("tidal", "artist followings");
  }

  getArtistReposts(_id: string, _options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    throw new ProviderUnsupportedCatalogOperationError("tidal", "artist reposts");
  }

  async getArtistBiography(id: string): Promise<ArtistBiography> {
    const document = await this.fetchDocument(
      `artists/${encodeURIComponent(id)}/relationships/biography`,
      { include: ["biography"] }
    );
    const resource =
      this.resolveIncludedResourcesByType(document, "artistBiographies")[0]
      ?? this.requireFirstResource(document, "Artist biography not found");
    return {
      artistId: id,
      text: this.getTextAttribute(resource, ["text", "body", "content", "biography", "description"]),
      summary: this.getOptionalTextAttribute(resource, ["summary", "excerpt"])
    };
  }

  async getAlbum(id: string): Promise<AlbumDetail> {
    const document = await this.fetchDocument(
      `albums/${encodeURIComponent(id)}`,
      { include: ["artists", "coverArt", "items"] }
    );
    const resource = this.requireFirstResource(document, "Album not found");
    const index = getTidalIncludedIndex(document);
    const album = await this.enrichAlbum(mapTidalAlbumResource(resource, index), resource);
    const trackResources = this.resolveIncludedResourcesByType(document, "tracks");
    const tracks = await Promise.all(
      trackResources.map((trackResource) =>
        this.enrichTrack(mapTidalTrackResource(trackResource, index), trackResource)
      )
    );

    return {
      ...album,
      tracks: tracks.length > 0 ? tracks : undefined
    };
  }

  async getAlbums(ids: string[], options?: CatalogAlbumBatchOptions): Promise<CatalogBatchResult<AlbumDetail>> {
    const normalizedIds = this.normalizeIds(ids);
    const barcodeIds = this.normalizeIds(options?.barcodeIds ?? []);
    if (normalizedIds.length === 0 && barcodeIds.length === 0) {
      return { data: [] };
    }

    const include = normalizeIncludes(
      options?.include,
      ["artists", "coverArt", "items"],
      TIDAL_ALBUM_BATCH_INCLUDES
    );
    const document = await this.fetchDocument(
      "albums",
      {
        countryCode: runtimeConfig.countryCode,
        include,
        "filter[id]": normalizedIds.length > 0 ? normalizedIds : undefined,
        "filter[barcodeId]": barcodeIds.length > 0 ? barcodeIds : undefined
      }
    );
    const index = getTidalIncludedIndex(document);
    const resources = this.resolveDocumentResources(document).filter((resource) => resource.type === "albums");
    const data = await Promise.all(resources.map(async (resource) => {
      const album = await this.enrichAlbum(mapTidalAlbumResource(resource, index), resource);
      const trackResources = this.getRelatedIncludedResources(resource, index, "items")
        .filter((trackResource) => trackResource.type === "tracks");
      const tracks = await Promise.all(trackResources.map((trackResource) =>
        this.enrichTrack(mapTidalTrackResource(trackResource, index), trackResource)
      ));

      return {
        ...album,
        tracks: tracks.length > 0 ? tracks : undefined
      };
    }));

    if (normalizedIds.length > 0) {
      return this.catalogBatch(data, normalizedIds);
    }

    const returnedBarcodeIds = new Set(data.map((album) => album.barcodeId).filter(Boolean));
    const missingIds = barcodeIds.filter((barcodeId) => !returnedBarcodeIds.has(barcodeId));
    return missingIds.length > 0 ? { data, missingIds } : { data };
  }

  async getAlbumTracks(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    const v1Tracks = options?.cursor ? [] : await this.getAlbumTracksFromV1Safe(id);
    if (v1Tracks.length > 0) {
      if (!options?.include?.length) {
        return { data: v1Tracks };
      }

      const ids = v1Tracks.map((track) => track.ref.id);
      const hydrated = await this.getTracksInBatches(ids, { include: options.include });
      const byId = new Map(v1Tracks.map((track) => [track.ref.id, track]));
      return {
        data: this.orderByRequestedIds(hydrated, ids).map((track) => ({
          ...byId.get(track.ref.id),
          ...track,
          trackNumber: track.trackNumber ?? byId.get(track.ref.id)?.trackNumber,
          volumeNumber: track.volumeNumber ?? byId.get(track.ref.id)?.volumeNumber,
          discNumber: track.discNumber ?? byId.get(track.ref.id)?.discNumber
        }))
      };
    }

    const document = await this.fetchDocument(
      `albums/${encodeURIComponent(id)}/relationships/items`,
      { include: ["items"], "page[cursor]": options?.cursor }
    );
    const resources = this.resolveDocumentResources(document).filter((resource) => resource.type === "tracks");

    if (options?.include?.length) {
      const ids = resources.map((resource) => resource.id);
      const hydrated = await this.getTracks(ids, { include: options.include });
      return this.catalogPage(this.orderByRequestedIds(hydrated.data, ids), document);
    }

    const data = await Promise.all(resources.map((resource) => this.enrichTrack(mapTidalTrackResource(resource, getTidalIncludedIndex(document)), resource)));
    return this.catalogPage(data, document);
  }

  async getPlaylist(_id: string): Promise<PlaylistDetail> {
    throw new ProviderUnsupportedCatalogOperationError("tidal", "playlist lookup");
  }

  async getTrack(id: string): Promise<TrackDetail> {
    const document = await this.fetchDocument(
      `tracks/${encodeURIComponent(id)}`,
      {
        countryCode: runtimeConfig.countryCode,
        include: ["artists", "albums.coverArt", "lyrics"]
      }
    );
    const resource = this.requireFirstResource(document, "Track not found");
    const index = getTidalIncludedIndex(document);
    const track = await this.enrichTrack(mapTidalTrackResource(resource, index), resource);
    const lyricsResource = this.getRelatedIncludedResources(resource, index, "lyrics")[0]
      ?? this.resolveIncludedResourcesByType(document, "lyrics")[0];

    return {
      ...track,
      lyrics: lyricsResource ? this.mapLyricsResource(id, lyricsResource) : undefined
    };
  }

  async getTracks(ids: string[], options?: CatalogBatchOptions): Promise<CatalogBatchResult<TrackDetail>> {
    const normalizedIds = this.normalizeIds(ids);
    if (normalizedIds.length === 0) {
      return { data: [] };
    }

    const include = normalizeIncludes(
      options?.include,
      ["artists", "albums.coverArt", "lyrics"],
      TIDAL_TRACK_BATCH_INCLUDES
    );
    const document = await this.fetchDocument(
      "tracks",
      {
        countryCode: runtimeConfig.countryCode,
        include,
        "filter[id]": normalizedIds
      }
    );
    const index = getTidalIncludedIndex(document);
    const resources = this.resolveDocumentResources(document).filter((resource) => resource.type === "tracks");
    const data = await Promise.all(resources.map(async (resource) => {
      const track = await this.enrichTrack(mapTidalTrackResource(resource, index), resource);
      const lyricsResource = this.getRelatedIncludedResources(resource, index, "lyrics")[0];

      return {
        ...track,
        lyrics: lyricsResource ? this.mapLyricsResource(resource.id, lyricsResource) : undefined
      };
    }));

    return this.catalogBatch(data, normalizedIds);
  }

  async getTrackRelated(id: string, options?: CatalogPageOptions): Promise<CatalogPageResult<TrackSummary[]>> {
    const document = await this.fetchDocument(
      `tracks/${encodeURIComponent(id)}/relationships/similarTracks`,
      {
        countryCode: runtimeConfig.countryCode,
        include: ["similarTracks", ...(options?.include ?? [])],
        "page[cursor]": options?.cursor
      }
    );
    const resources = this.resolveDocumentResources(document).filter((resource) => resource.type === "tracks");

    if (options?.include?.length) {
      const ids = resources.map((resource) => resource.id);
      const hydrated = await this.getTracks(ids, { include: options.include });
      return this.catalogPage(this.orderByRequestedIds(hydrated.data, ids), document);
    }

    const data = await Promise.all(resources.map((resource) => this.enrichTrack(mapTidalTrackResource(resource, getTidalIncludedIndex(document)), resource)));
    return this.catalogPage(data, document);
  }

  async getTrackLyrics(id: string): Promise<TrackLyrics> {
    const document = await this.fetchDocument(
      `tracks/${encodeURIComponent(id)}/relationships/lyrics`,
      {
        countryCode: runtimeConfig.countryCode,
        include: ["lyrics"]
      }
    );
    const resource = this.resolveDocumentResources(document)[0];
    if (!resource) {
      return {
        trackId: id,
        text: "",
        subtitles: undefined
      };
    }
    return {
      trackId: id,
      text: this.getTextAttribute(resource, ["text", "lyrics", "body", "content"]),
      subtitles: this.getOptionalTextAttribute(resource, ["subtitles", "syncLyrics", "lrc", "lrcText"])
    };
  }

  async resolveUrl(url: string): Promise<CatalogResolveResult> {
    return resolveTidalUrl(url);
  }

  private async enrichSearchHit(
    hit: SearchHit,
    resource: TidalJsonApiResource
  ) {
    switch (hit.type) {
      case "artist":
        return {
          type: "artist" as const,
          item: await this.enrichArtist(hit.item, resource)
        };
      case "album":
        return {
          type: "album" as const,
          item: await this.enrichAlbum(hit.item, resource)
        };
      case "track":
        return {
          type: "track" as const,
          item: await this.enrichTrack(hit.item, resource)
        };
      default:
        return hit;
    }
  }

  private async enrichSearchHitSafe(
    hit: SearchHit,
    resource: TidalJsonApiResource,
    context: string
  ) {
    try {
      return await this.enrichSearchHit(hit, resource);
    } catch (error) {
      logger.warn("TIDAL search hit enrichment failed", {
        context,
        resourceType: resource.type,
        resourceId: resource.id,
        message: error instanceof Error ? error.message : String(error)
      });
      return hit;
    }
  }

  private async hydrateSparseTopHitSafe(hit: SearchHit, context: string): Promise<SearchHit> {
    try {
      if (hit.type === "track") {
        if (hit.item.artists?.length) return hit;
        const track = await this.getTrack(hit.item.ref.id);
        return { type: "track", item: track };
      }

      if (hit.type === "album") {
        if (hit.item.artists?.length) return hit;
        const album = await this.getAlbum(hit.item.ref.id);
        return { type: "album", item: album };
      }

      if (hit.type === "artist") {
        const name = hit.item.name?.trim() ?? "";
        if (name.length > 0) return hit;
        const artist = await this.getArtist(hit.item.ref.id);
        return { type: "artist", item: artist };
      }

      return hit;
    } catch (error) {
      logger.warn("TIDAL top hit hydration failed", {
        context,
        hitType: hit.type,
        hitId: hit.item.ref.id,
        message: error instanceof Error ? error.message : String(error)
      });
      return hit;
    }
  }

  private async hydrateSparseTrackSafe(track: TrackSummary, context: string): Promise<TrackSummary> {
    try {
      if (track.artists?.length) return track;
      return await this.getTrack(track.ref.id);
    } catch (error) {
      logger.warn("TIDAL search track hydration failed", {
        context,
        trackId: track.ref.id,
        message: error instanceof Error ? error.message : String(error)
      });
      return track;
    }
  }

  private async enrichArtist(
    artist: ArtistSummary,
    resource: TidalJsonApiResource
  ): Promise<ArtistSummary> {
    if (hasRenderableImage(artist.image)) {
      return artist;
    }

    const response = await this.fetchRelatedDocument(getTidalRelationshipSelfLink(resource, "profileArt"));
    const image = response ? this.getFirstDocumentImage(response) : undefined;

    return {
      ...artist,
      image: image ?? artist.image
    };
  }

  private async enrichArtistSafe(
    artist: ArtistSummary,
    resource: TidalJsonApiResource,
    context: string
  ) {
    try {
      return await this.enrichArtist(artist, resource);
    } catch (error) {
      logger.warn("TIDAL artist enrichment failed", {
        context,
        resourceId: resource.id,
        message: error instanceof Error ? error.message : String(error)
      });
      return artist;
    }
  }

  private async enrichAlbum(
    album: AlbumSummary,
    resource: TidalJsonApiResource
  ): Promise<AlbumSummary> {
    if (album.artists?.length && hasRenderableImage(album.image)) {
      return album;
    }

    const [artistsResponse, coverArtResponse] = await Promise.all([
      album.artists?.length
        ? Promise.resolve(null)
        : this.fetchRelatedDocument(getTidalRelationshipSelfLink(resource, "artists"), { include: "artists" }),
      hasRenderableImage(album.image)
        ? Promise.resolve(null)
        : this.fetchRelatedDocument(getTidalRelationshipSelfLink(resource, "coverArt"))
    ]);

    const artists = artistsResponse
      ? this.mapArtistListFromDocument(artistsResponse)
      : [];
    const image = coverArtResponse ? this.getFirstDocumentImage(coverArtResponse) : undefined;

    return {
      ...album,
      artists: artists.length > 0 ? artists : album.artists,
      image: image ?? album.image
    };
  }

  private async enrichAlbumSafe(
    album: AlbumSummary,
    resource: TidalJsonApiResource,
    context: string
  ) {
    try {
      return await this.enrichAlbum(album, resource);
    } catch (error) {
      logger.warn("TIDAL album enrichment failed", {
        context,
        resourceId: resource.id,
        message: error instanceof Error ? error.message : String(error)
      });
      return album;
    }
  }

  private async enrichTrack(
    track: TrackSummary,
    resource: TidalJsonApiResource
  ): Promise<TrackSummary> {
    const needsArtists = !track.artists?.length;
    const needsAlbum = !track.album;
    const needsImage = !hasRenderableImage(track.image) && !hasRenderableImage(track.album?.image);

    if (!needsArtists && !needsAlbum && !needsImage) {
      return track;
    }

    const [artistsResponse, albumsResponse] = await Promise.all([
      needsArtists
        ? this.fetchRelatedDocument(getTidalRelationshipSelfLink(resource, "artists"), { include: "artists" })
        : Promise.resolve(null),
      needsAlbum || needsImage
        ? this.fetchRelatedDocument(getTidalRelationshipSelfLink(resource, "albums"), { include: "albums" })
        : Promise.resolve(null)
    ]);

    const artists = artistsResponse
      ? this.mapArtistListFromDocument(artistsResponse)
      : [];
    const albumResources = albumsResponse
      ? this.resolveDocumentResources(albumsResponse).filter((item) => item.type === "albums")
      : [];
    const albums = albumsResponse
      ? this.mapAlbumListFromDocument(albumsResponse)
      : [];
    const firstAlbumResource = albumResources[0];
    const firstAlbum = albums[0];
    const albumCoverResponse = firstAlbumResource && needsImage
      ? await this.fetchRelatedDocument(getTidalRelationshipSelfLink(firstAlbumResource, "coverArt"))
      : null;
    const albumImage = albumCoverResponse ? this.getFirstDocumentImage(albumCoverResponse) : firstAlbum?.image;
    const album = firstAlbum
      ? {
          ...firstAlbum,
          image: albumImage ?? firstAlbum.image
        }
      : track.album;

    return {
      ...track,
      artists: artists.length > 0 ? artists : track.artists,
      album,
      image: albumImage ?? album?.image ?? track.image
    };
  }

  private async enrichTrackSafe(
    track: TrackSummary,
    resource: TidalJsonApiResource,
    context: string
  ) {
    try {
      return await this.enrichTrack(track, resource);
    } catch (error) {
      logger.warn("TIDAL track enrichment failed", {
        context,
        resourceId: resource.id,
        message: error instanceof Error ? error.message : String(error)
      });
      return track;
    }
  }

  private mapArtistListFromDocument(document: TidalJsonApiDocument): ArtistSummary[] {
    const index = getTidalIncludedIndex(document);
    const resources = this.resolveDocumentResources(document);

    return resources
      .filter((resource) => resource.type === "artists")
      .map((resource) => mapTidalArtistResource(resource, index));
  }

  private mapAlbumListFromDocument(document: TidalJsonApiDocument): AlbumSummary[] {
    const index = getTidalIncludedIndex(document);
    const resources = this.resolveDocumentResources(document);

    return resources
      .filter((resource) => resource.type === "albums")
      .map((resource) => mapTidalAlbumResource(resource, index));
  }

  private getFirstDocumentImage(document: TidalJsonApiDocument): ImageRef | undefined {
    const resource = this.resolveDocumentResources(document)[0];
    if (!resource) {
      return undefined;
    }

    return mapTidalArtworkResource(resource).image ?? {
      artworkId: resource.id
    };
  }

  private getDocumentResources(document: TidalJsonApiDocument) {
    if (Array.isArray(document.data)) {
      return document.data;
    }

    if (!document.data) {
      return [];
    }

    return [document.data];
  }

  private resolveDocumentResources(document: TidalJsonApiDocument) {
    const resources = this.getDocumentResources(document);
    const index = getTidalIncludedIndex(document);

    return resources.map((resource) => this.resolveResource(resource, index));
  }

  private resolveIncludedResourcesByType(document: TidalJsonApiDocument, type: string) {
    return (document.included ?? [])
      .filter((resource) => resource.type === type)
      .map((resource) => this.resolveResource(resource, getTidalIncludedIndex(document)));
  }

  private getRelatedIncludedResources(
    resource: TidalJsonApiResource,
    index: Map<string, TidalJsonApiResource>,
    relationshipName: string
  ) {
    return this.getRelationshipIdentifiers(resource, relationshipName)
      .map((identifier) => this.getIncludedResource(index, identifier))
      .filter((value): value is TidalJsonApiResource => Boolean(value))
      .map((related) => this.resolveResource(related, index));
  }

  private getRelationshipIdentifiers(
    resource: TidalJsonApiResource,
    relationshipName: string
  ): TidalJsonApiIdentifier[] {
    const data = resource.relationships?.[relationshipName]?.data;
    if (!data) {
      return [];
    }

    return Array.isArray(data) ? data : [data];
  }

  private catalogPage<TData>(data: TData, document: TidalJsonApiDocument): CatalogPageResult<TData> {
    const nextCursor = this.getNextPageCursor(document);
    return nextCursor ? { data, page: { nextCursor } } : { data };
  }

  private catalogBatch<TData extends { ref: { id: string } }>(
    data: TData[],
    requestedIds: string[]
  ): CatalogBatchResult<TData> {
    if (requestedIds.length === 0) {
      return { data };
    }

    const returnedIds = new Set(data.map((item) => item.ref.id));
    const missingIds = requestedIds.filter((id) => !returnedIds.has(id));

    return missingIds.length > 0 ? { data, missingIds } : { data };
  }

  private orderByRequestedIds<TData extends { ref: { id: string } }>(
    data: TData[],
    requestedIds: string[]
  ) {
    const byId = new Map(data.map((item) => [item.ref.id, item]));
    return requestedIds
      .map((id) => byId.get(id))
      .filter((item): item is TData => Boolean(item));
  }

  private normalizeIds(ids: string[]) {
    return [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  }

  private mapBiographyResource(artistId: string, resource: TidalJsonApiResource): ArtistBiography {
    return {
      artistId,
      text: this.getTextAttribute(resource, ["text", "body", "content", "biography", "description"]),
      summary: this.getOptionalTextAttribute(resource, ["summary", "excerpt"])
    };
  }

  private mapLyricsResource(trackId: string, resource: TidalJsonApiResource): TrackLyrics {
    return {
      trackId,
      text: this.getTextAttribute(resource, ["text", "lyrics", "body", "content"]),
      subtitles: this.getOptionalTextAttribute(resource, ["subtitles", "syncLyrics", "lrc", "lrcText"])
    };
  }

  private getNextPageCursor(document: TidalJsonApiDocument) {
    const next = document.links?.next;
    const href = typeof next === "string"
      ? next
      : next && typeof next === "object" && typeof (next as { href?: unknown }).href === "string"
        ? (next as { href: string }).href
        : undefined;

    if (!href) {
      return undefined;
    }

    try {
      const url = new URL(href, "https://openapi.tidal.com");
      return url.searchParams.get("page[cursor]") ?? undefined;
    } catch {
      return undefined;
    }
  }

  private resolveResource(
    resource: TidalJsonApiResource,
    index: Map<string, TidalJsonApiResource>
  ) {
    if (resource.attributes) {
      return resource;
    }

    const resolved = this.getIncludedResource(index, resource);
    return resolved ?? resource;
  }

  private getIncludedResource(
    index: Map<string, TidalJsonApiResource>,
    identifier: TidalJsonApiIdentifier
  ) {
    return index.get(`${identifier.type}:${identifier.id}`) ?? null;
  }

  private async fetchRelatedDocument(
    relationshipSelfLink?: string,
    query?: Record<string, string | number | boolean | undefined>
  ): Promise<TidalJsonApiDocument | null> {
    if (!relationshipSelfLink) {
      return null;
    }

    const url = new URL(relationshipSelfLink, "https://openapi.tidal.com");
    const path = `${url.pathname.replace(/^\//, "")}${url.search}`;

    const mergedQuery = {
      ...query
    };

    return this.http.get<TidalJsonApiDocument>(path, mergedQuery, { auth: "browse" });
  }

  private fetchDocument(
    path: string,
    query?: Record<string, string | number | boolean | (string | number | boolean)[] | undefined>
  ) {
    return this.http.get<TidalJsonApiDocument>(path, query, { auth: "browse" });
  }

  private async fetchV1Document<T>(
    path: string,
    query?: Record<string, string | number | boolean | undefined>
  ) {
    return this.http.get<T>(`https://tidal.com/v1/${path.replace(/^\/+/, "")}`, query, { auth: "browse" });
  }

  private async getAlbumTracksFromV1Safe(albumId: string) {
    try {
      return await this.getAlbumTracksFromV1(albumId);
    } catch (error) {
      logger.warn("TIDAL v1 album track mapping failed", {
        albumId,
        message: error instanceof Error ? error.message : String(error)
      });
      return [];
    }
  }

  private async getAlbumTracksFromV1(albumId: string): Promise<TrackSummary[]> {
    const page = await this.fetchV1Document<TidalV1AlbumPage>(
      "pages/album",
      {
        albumId,
        countryCode: runtimeConfig.countryCode,
        locale: "en_US",
        deviceType: "BROWSER"
      }
    );
    const headerAlbum = page.rows
      ?.flatMap((row) => row.modules ?? [])
      .find((module) => module.type === "ALBUM_HEADER" && module.album)
      ?.album;
    const tracks: TrackSummary[] = [];

    for (const row of page.rows ?? []) {
      for (const module of row.modules ?? []) {
        if (module.type !== "ALBUM_ITEMS") {
          continue;
        }

        for (const entry of module.pagedList?.items ?? []) {
          const item = entry.item;
          if (!item?.id) {
            continue;
          }

          tracks.push(this.mapV1AlbumTrack(item, headerAlbum));
        }
      }
    }

    return tracks;
  }

  private async getTracksInBatches(ids: string[], options?: CatalogBatchOptions) {
    const chunkSize = 20;
    const chunks: string[][] = [];

    for (let index = 0; index < ids.length; index += chunkSize) {
      chunks.push(ids.slice(index, index + chunkSize));
    }

    const results = await Promise.all(chunks.map((chunk) => this.getTracks(chunk, options)));
    return results.flatMap((result) => result.data);
  }

  private mapV1AlbumTrack(
    item: TidalV1AlbumTrack,
    headerAlbum?: TidalV1Album
  ): TrackSummary {
    const album = item.album ?? headerAlbum;
    const albumArtists = headerAlbum?.artists ?? item.artists;

    return {
      ref: {
        provider: "tidal",
        id: String(item.id),
        url: item.url
      },
      title: item.title ?? "",
      artists: this.mapV1Artists(item.artists),
      album: album?.id
        ? {
            ref: {
              provider: "tidal",
              id: String(album.id),
              url: album.url
            },
            title: album.title ?? "",
            image: album.cover ? { artworkId: album.cover } : undefined,
            artists: this.mapV1Artists(albumArtists),
            albumType: headerAlbum ? this.normalizeV1AlbumType(headerAlbum.type) : undefined,
            releaseDate: album.releaseDate ?? headerAlbum?.releaseDate,
            explicit: headerAlbum?.explicit,
            numberOfVolumes: headerAlbum?.numberOfVolumes,
            numberOfItems: headerAlbum?.numberOfTracks,
            copyright: headerAlbum?.copyright,
            mediaTags: headerAlbum?.mediaMetadata?.tags
          }
        : undefined,
      durationMs: typeof item.duration === "number" ? item.duration * 1000 : undefined,
      explicit: item.explicit,
      image: album?.cover ? { artworkId: album.cover } : undefined,
      popularity: item.popularity,
      trackNumber: item.trackNumber,
      volumeNumber: item.volumeNumber,
      discNumber: item.discNumber,
      version: item.version ?? undefined,
      releaseDate: album?.releaseDate ?? headerAlbum?.releaseDate,
      accessType: item.accessType,
      mediaTags: item.mediaMetadata?.tags,
      createdAt: item.streamStartDate
    };
  }

  private mapV1Artists(
    artists?: TidalV1Artist[]
  ): ArtistSummary[] | undefined {
    const mapped = (artists ?? [])
      .filter((artist) => artist.id)
      .map((artist) => ({
        ref: {
          provider: "tidal" as const,
          id: String(artist.id)
        },
        name: artist.name ?? "",
        image: artist.picture ? { artworkId: artist.picture } : undefined,
        handle: artist.handle ?? undefined
      }));

    return mapped.length > 0 ? mapped : undefined;
  }

  private normalizeV1AlbumType(value: unknown): AlbumSummary["albumType"] {
    if (typeof value !== "string") {
      return undefined;
    }

    switch (value.toUpperCase()) {
      case "ALBUM":
        return "album";
      case "SINGLE":
        return "single";
      case "EP":
        return "ep";
      case "COMPILATION":
        return "compilation";
      case "LIVE":
        return "live";
      default:
        return "unknown";
    }
  }

  private requireFirstResource(document: TidalJsonApiDocument, message: string) {
    const resource = this.resolveDocumentResources(document)[0];
    if (!resource) {
      throw new Error(message);
    }

    return resource;
  }

  private getTextAttribute(resource: TidalJsonApiResource, keys: string[]) {
    const value = this.getOptionalTextAttribute(resource, keys);
    if (value) {
      return value;
    }

    return "";
  }

  private getOptionalTextAttribute(resource: TidalJsonApiResource, keys: string[]) {
    for (const key of keys) {
      const value = resource.attributes?.[key];
      if (typeof value === "string" && value.trim().length > 0) {
        return value;
      }
    }

    return undefined;
  }

  private applySearchResultsLimit(
    result: SearchResultsResult,
    limit?: SearchResultsLimitOptions
  ): SearchResultsResult {
    if (!limit) {
      return result;
    }

    return {
      topHits: typeof limit.topHits === "number" ? result.topHits.slice(0, limit.topHits) : result.topHits,
      tracks: typeof limit.tracks === "number" ? result.tracks.slice(0, limit.tracks) : result.tracks,
      albums: typeof limit.albums === "number" ? result.albums.slice(0, limit.albums) : result.albums,
      artists: typeof limit.artists === "number" ? result.artists.slice(0, limit.artists) : result.artists
    };
  }
}
