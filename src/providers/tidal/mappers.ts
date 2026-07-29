import type {
  AlbumSummary,
  AlbumType,
  ArtistSummary,
  ArtworkSummary,
  ArtworkVariant,
  ImageRef,
  ProviderRef,
  TrackSummary
} from "../../types/media";
import type { SearchHit, SearchResultsResult, SearchSuggestion, SearchSuggestionsResult } from "../../types/search";
import type { TidalSearchResultsResponse, TidalSearchSuggestionResponse } from "./types";

export type TidalJsonApiLinks = {
  self?: string;
  related?: string;
};

export type TidalJsonApiIdentifier = {
  id: string;
  type: string;
};

export type TidalJsonApiRelationship = {
  data?: TidalJsonApiIdentifier | TidalJsonApiIdentifier[] | null;
  links?: TidalJsonApiLinks;
};

export type TidalJsonApiResource = {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
  links?: TidalJsonApiLinks;
  relationships?: Record<string, TidalJsonApiRelationship | undefined>;
};

type TidalJsonApiDocument = {
  data?: TidalJsonApiResource | TidalJsonApiResource[] | null;
  included?: TidalJsonApiResource[];
};

export function getTidalIncludedIndex(document: {
  included?: TidalJsonApiResource[];
}) {
  const index = new Map<string, TidalJsonApiResource>();

  for (const resource of document.included ?? []) {
    index.set(`${resource.type}:${resource.id}`, resource);
  }

  return index;
}

const tidalWebPathByResourceType: Record<string, string> = {
  artists: "artist",
  albums: "album",
  tracks: "track",
  playlists: "playlist"
};

function getTidalWebUrl(resource: TidalJsonApiResource) {
  const kind = tidalWebPathByResourceType[resource.type];
  return kind ? `https://tidal.com/${kind}/${resource.id}` : undefined;
}

function getExternalLinks(resource: TidalJsonApiResource) {
  const links = resource.attributes?.externalLinks;
  if (!Array.isArray(links)) {
    return undefined;
  }

  const externalLinks = links
    .filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === "object")
    .map((value) => {
      const url = typeof value.href === "string" ? value.href : typeof value.url === "string" ? value.url : undefined;
      if (!url) {
        return null;
      }

      return {
        url,
        label: getString(value.label ?? value.name),
        type: getString(value.type)
      };
    })
    .filter((value): value is NonNullable<typeof value> => Boolean(value));

  return externalLinks.length > 0 ? externalLinks : undefined;
}

function parseIsoDurationToMs(value: unknown) {
  if (typeof value !== "string") {
    return undefined;
  }

  const match = value.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!match) {
    return undefined;
  }

  const hours = Number.parseInt(match[1] ?? "0", 10);
  const minutes = Number.parseInt(match[2] ?? "0", 10);
  const seconds = Number.parseInt(match[3] ?? "0", 10);

  return ((hours * 3600) + (minutes * 60) + seconds) * 1000;
}

function getString(value: unknown) {
  return typeof value === "string" ? value : undefined;
}

function getBoolean(value: unknown) {
  return typeof value === "boolean" ? value : undefined;
}

function getStringArray(value: unknown) {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : undefined;
}

function getCopyrightText(value: unknown) {
  if (typeof value === "string") {
    return value;
  }

  if (value && typeof value === "object" && typeof (value as { text?: unknown }).text === "string") {
    return (value as { text: string }).text;
  }

  return undefined;
}

function toProviderRef(resource: TidalJsonApiResource): ProviderRef {
  return {
    provider: "tidal",
    id: resource.id,
    url: getTidalWebUrl(resource)
  };
}

function toNumeric(value: unknown) {
  return typeof value === "number" ? value : undefined;
}

function normalizeAlbumType(value: unknown): AlbumType | undefined {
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

function getIncludedIndex(document: TidalJsonApiDocument) {
  return getTidalIncludedIndex(document);
}

function getIncludedResource(
  index: Map<string, TidalJsonApiResource>,
  identifier?: TidalJsonApiIdentifier | null
) {
  if (!identifier) {
    return null;
  }

  return index.get(`${identifier.type}:${identifier.id}`) ?? null;
}

function getRelationshipIdentifier(
  resource: TidalJsonApiResource,
  relationshipName: string
): TidalJsonApiIdentifier | null {
  const relationship = resource.relationships?.[relationshipName];
  const data = relationship?.data;

  if (!data || Array.isArray(data)) {
    return null;
  }

  return data;
}

function getRelationshipIdentifiers(
  resource: TidalJsonApiResource,
  relationshipName: string
): TidalJsonApiIdentifier[] {
  const relationship = resource.relationships?.[relationshipName];
  const data = relationship?.data;

  if (!Array.isArray(data)) {
    return [];
  }

  return data;
}

function getRootDocumentResource(document: TidalJsonApiDocument) {
  if (Array.isArray(document.data) || !document.data) {
    return null;
  }

  return document.data;
}

function getRelationshipResources(
  document: TidalJsonApiDocument,
  relationshipName: string
) {
  const root = getRootDocumentResource(document);
  if (!root) {
    return [];
  }

  const index = getIncludedIndex(document);

  return getRelationshipIdentifiers(root, relationshipName)
    .map((identifier) => getIncludedResource(index, identifier))
    .filter((value): value is TidalJsonApiResource => Boolean(value));
}

function getImageRef(
  resource: TidalJsonApiResource,
  index: Map<string, TidalJsonApiResource>,
  relationshipName: string
): ImageRef | undefined {
  const identifier = getRelationshipIdentifier(resource, relationshipName);
  if (!identifier) {
    return undefined;
  }

  const imageResource = getIncludedResource(index, identifier);
  const image = imageResource ? mapTidalArtworkResource(imageResource).image : undefined;

  return image ?? {
    artworkId: identifier.id
  };
}

export function mapTidalArtistResource(
  resource: TidalJsonApiResource,
  index: Map<string, TidalJsonApiResource> = new Map()
): ArtistSummary {
  return {
    ref: toProviderRef(resource),
    name: String(resource.attributes?.name ?? ""),
    image: getImageRef(resource, index, "profileArt"),
    popularity: typeof resource.attributes?.popularity === "number" ? resource.attributes.popularity : undefined,
    spotlighted: getBoolean(resource.attributes?.spotlighted),
    handle: getString(resource.attributes?.handle),
    contributionsEnabled: getBoolean(resource.attributes?.contributionsEnabled),
    externalLinks: getExternalLinks(resource)
  };
}

export function mapTidalAlbumResource(
  resource: TidalJsonApiResource,
  index: Map<string, TidalJsonApiResource> = new Map()
): AlbumSummary {
  const artists = getRelationshipIdentifiers(resource, "artists")
    .map((identifier) => getIncludedResource(index, identifier))
    .filter((value): value is TidalJsonApiResource => Boolean(value))
    .map((artist) => mapTidalArtistResource(artist, index));

  return {
    ref: toProviderRef(resource),
    title: String(resource.attributes?.title ?? ""),
    image: getImageRef(resource, index, "coverArt"),
    artists: artists.length > 0 ? artists : undefined,
    albumType: normalizeAlbumType(resource.attributes?.albumType ?? resource.attributes?.type),
    releaseDate: typeof resource.attributes?.releaseDate === "string" ? resource.attributes.releaseDate : undefined,
    popularity: typeof resource.attributes?.popularity === "number" ? resource.attributes.popularity : undefined,
    explicit: getBoolean(resource.attributes?.explicit),
    barcodeId: getString(resource.attributes?.barcodeId),
    numberOfVolumes: toNumeric(resource.attributes?.numberOfVolumes),
    numberOfItems: toNumeric(resource.attributes?.numberOfItems),
    durationMs: parseIsoDurationToMs(resource.attributes?.duration),
    copyright: getCopyrightText(resource.attributes?.copyright),
    accessType: getString(resource.attributes?.accessType),
    availability: getStringArray(resource.attributes?.availability),
    mediaTags: getStringArray(resource.attributes?.mediaTags),
    externalLinks: getExternalLinks(resource)
  };
}

export function mapTidalTrackResource(
  resource: TidalJsonApiResource,
  index: Map<string, TidalJsonApiResource> = new Map()
): TrackSummary {
  const albumIdentifier = getRelationshipIdentifier(resource, "album") ?? getRelationshipIdentifier(resource, "albums");
  const albumResource = getIncludedResource(index, albumIdentifier);
  const artists = getRelationshipIdentifiers(resource, "artists")
    .map((identifier) => getIncludedResource(index, identifier))
    .filter((value): value is TidalJsonApiResource => Boolean(value))
    .map((artist) => mapTidalArtistResource(artist, index));

    return {
      ref: toProviderRef(resource),
      title: String(resource.attributes?.title ?? ""),
      artists: artists.length > 0 ? artists : undefined,
      album: albumResource ? mapTidalAlbumResource(albumResource, index) : undefined,
      durationMs: typeof resource.attributes?.duration === "number"
        ? Math.round(resource.attributes.duration * 1000)
        : typeof resource.attributes?.durationMs === "number"
          ? resource.attributes.durationMs
          : parseIsoDurationToMs(resource.attributes?.duration),
      explicit: typeof resource.attributes?.explicit === "boolean" ? resource.attributes.explicit : undefined,
      image: getImageRef(resource, index, "coverArt") ?? (albumResource ? getImageRef(albumResource, index, "coverArt") : undefined),
      popularity: typeof resource.attributes?.popularity === "number" ? resource.attributes.popularity : undefined,
      trackNumber: toNumeric(resource.attributes?.trackNumber),
      volumeNumber: toNumeric(resource.attributes?.volumeNumber),
      discNumber: toNumeric(resource.attributes?.discNumber),
      version: getString(resource.attributes?.version),
      releaseDate: getString(resource.attributes?.releaseDate),
      isrc: getString(resource.attributes?.isrc),
      copyright: getCopyrightText(resource.attributes?.copyright),
      bpm: toNumeric(resource.attributes?.bpm),
      key: getString(resource.attributes?.key),
      keyScale: getString(resource.attributes?.keyScale),
      accessType: getString(resource.attributes?.accessType),
      availability: getStringArray(resource.attributes?.availability),
      mediaTags: getStringArray(resource.attributes?.mediaTags),
      externalLinks: getExternalLinks(resource),
      createdAt: getString(resource.attributes?.createdAt)
    };
}

export function mapTidalArtworkResource(
  resource: TidalJsonApiResource
): ArtworkSummary {
  const files = Array.isArray(resource.attributes?.files)
    ? resource.attributes.files
        .filter((value): value is { href?: unknown; meta?: { width?: unknown; height?: unknown } } => Boolean(value) && typeof value === "object")
        .map((file): ArtworkVariant | null => {
          if (typeof file.href !== "string") {
            return null;
          }

          return {
            url: file.href,
            width: toNumeric(file.meta?.width),
            height: toNumeric(file.meta?.height)
          };
        })
        .filter((file): file is ArtworkVariant => Boolean(file))
        .sort((left, right) => (right.width ?? 0) - (left.width ?? 0))
    : [];

  const primary = files[0];
  const visualMetadata = resource.attributes?.visualMetadata;

  return {
    ref: toProviderRef(resource),
    mediaType: getString(resource.attributes?.mediaType),
    image: primary
      ? {
          artworkId: resource.id,
          url: primary.url,
          width: primary.width,
          height: primary.height
        }
      : {
          artworkId: resource.id
        },
    variants: files.length > 0 ? files : undefined,
    visualMetadata: visualMetadata && typeof visualMetadata === "object"
      ? {
          selectedPaletteColor: getString((visualMetadata as Record<string, unknown>).selectedPaletteColor),
          blurHash: getString((visualMetadata as Record<string, unknown>).blurHash),
          status: getString((visualMetadata as Record<string, unknown>).status)
        }
      : undefined
  };
}

export function mapTidalSearchHitResource(
  resource: TidalJsonApiResource,
  index: Map<string, TidalJsonApiResource> = new Map()
): SearchHit | null {
  switch (resource.type) {
    case "artists":
      return { type: "artist", item: mapTidalArtistResource(resource, index) };
    case "albums":
      return { type: "album", item: mapTidalAlbumResource(resource, index) };
    case "tracks":
      return { type: "track", item: mapTidalTrackResource(resource, index) };
    default:
      return null;
  }
}

export function getTidalRelationshipSelfLink(
  resource: TidalJsonApiResource,
  relationshipName: string
) {
  return resource.relationships?.[relationshipName]?.links?.self;
}

export function getTidalSearchSuggestionDirectHitResources(
  response: TidalSearchSuggestionResponse
) {
  const document = response as TidalJsonApiDocument;
  return getRelationshipResources(document, "directHits")
    .sort((left, right) => {
      const leftPopularity = typeof left.attributes?.popularity === "number" ? left.attributes.popularity : -1;
      const rightPopularity = typeof right.attributes?.popularity === "number" ? right.attributes.popularity : -1;

      return rightPopularity - leftPopularity;
    })
    .slice(0, 5);
}

export function mapTidalSearchSuggestions(
  response: TidalSearchSuggestionResponse
): SearchSuggestionsResult {
  const document = response as TidalJsonApiDocument;
  const index = getIncludedIndex(document);
  const root = !Array.isArray(document.data) ? document.data : null;

  const suggestionValues = Array.isArray(root?.attributes?.suggestions)
    ? root?.attributes?.suggestions
    : [];

  const suggestions: SearchSuggestion[] = suggestionValues
    .filter((value): value is string => typeof value === "string")
    .map((value) => ({ value }));

  const directHits = getTidalSearchSuggestionDirectHitResources(response)
    .map((resource) => mapTidalSearchHitResource(resource, index))
    .filter((value): value is SearchHit => Boolean(value))

  return {
    suggestions,
    directHits
  };
}

export function getTidalSearchResultsTopHitResources(
  response: TidalSearchResultsResponse
) {
  return getRelationshipResources(response as TidalJsonApiDocument, "topHits");
}

export function getTidalSearchResultsTrackResources(
  response: TidalSearchResultsResponse
) {
  return getRelationshipResources(response as TidalJsonApiDocument, "tracks");
}

export function getTidalSearchResultsAlbumResources(
  response: TidalSearchResultsResponse
) {
  return getRelationshipResources(response as TidalJsonApiDocument, "albums");
}

export function getTidalSearchResultsArtistResources(
  response: TidalSearchResultsResponse
) {
  return getRelationshipResources(response as TidalJsonApiDocument, "artists");
}

export function mapTidalSearchResults(
  response: TidalSearchResultsResponse
): SearchResultsResult {
  const document = response as TidalJsonApiDocument;
  const index = getIncludedIndex(document);

  const topHits = getTidalSearchResultsTopHitResources(response)
    .map((resource) => mapTidalSearchHitResource(resource, index))
    .filter((value): value is SearchHit => Boolean(value));
  const tracks = getTidalSearchResultsTrackResources(response)
    .map((resource) => mapTidalTrackResource(resource, index));
  const albums = getTidalSearchResultsAlbumResources(response)
    .map((resource) => mapTidalAlbumResource(resource, index));
  const artists = getTidalSearchResultsArtistResources(response)
    .map((resource) => mapTidalArtistResource(resource, index));

  return {
    topHits,
    tracks,
    albums,
    artists
  };
}
