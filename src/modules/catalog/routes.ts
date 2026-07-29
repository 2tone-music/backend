import Elysia, { status, t } from "elysia";
import type { TSchema } from "@sinclair/typebox";
import type { AppSingleton } from "../../core/app-types";
import { logger } from "../../lib/logger";
import type { CatalogItemResponse, CatalogPage, CatalogQueryResponse } from "../../types/media";
import {
  AlbumDetailSchema,
  AlbumSummarySchema,
  ArtistBiographySchema,
  ArtistDetailSchema,
  ArtistSummarySchema,
  ArtworkPaletteResponseSchema,
  ArtworkSummarySchema,
  CatalogPlaylistDetailSchema,
  CatalogResolveResultSchema,
  ErrorResponseSchema,
  ProviderAccessSchema,
  SearchResultsSchema,
  SearchSuggestionsSchema,
  TrackDetailSchema,
  TrackLyricsSchema,
  TrackSummarySchema,
  catalogItemResponse,
  catalogQueryResponse
} from "../../types/response-schemas";
import { ProviderNotConfiguredError, ProviderUnsupportedCatalogOperationError, PROVIDER_NAMES, type ProviderName } from "../../providers";
import {
  SoundCloudApiError,
  SoundCloudConfigError,
  SoundCloudUnsupportedCatalogOperationError
} from "../../providers/soundcloud";
import {
  TidalAccountFlaggedError,
  TidalApiError,
  TidalAuthError,
  TidalRateLimitError
} from "../../providers/tidal";
import { isYouTubeHostname, YouTubeApiError, YouTubeUnsupportedCatalogOperationError } from "../../providers/youtube";
import { getSessionTokenFromRequest, requireSession } from "../auth";
import { getLyricsWithFallback } from "../lyrics/service";
import { requireBotUser } from "../auth/bot-auth";
import {
  ArtworkPaletteDecodeError,
  ArtworkPaletteFetchError,
  ArtworkPaletteValidationError,
  getArtworkPalette
} from "./artwork-palette";

function catalogProvider(input: ProviderName | undefined) {
  return input ?? "tidal";
}

function catalogItem<TData>(provider: ProviderName, id: string, result: TData | { data: TData; page?: CatalogPage }): CatalogItemResponse<TData> {
  if (result && typeof result === "object" && "data" in result) {
    return {
      provider,
      id,
      data: result.data,
      page: result.page
    };
  }

  return {
    provider,
    id,
    data: result
  };
}

function catalogQuery<TData>(provider: ProviderName, query: string, data: TData): CatalogQueryResponse<TData> {
  return {
    provider,
    query,
    data
  };
}

function catalogBatch<TData>(
  provider: ProviderName,
  ids: string[],
  result: { data: TData[]; missingIds?: string[] }
) {
  return {
    provider,
    ids,
    data: result.data,
    missingIds: result.missingIds
  };
}

function parseList(value: string | undefined) {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function catalogBatchResponse(data: TSchema) {
  return t.Object({
    provider: t.UnionEnum(PROVIDER_NAMES),
    ids: t.Array(t.String()),
    data,
    missingIds: t.Optional(t.Array(t.String()))
  });
}

function resolveProviderFromUrl(input: string): ProviderName {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new Error("Invalid URL");
  }

  const hostname = url.hostname.toLowerCase();
  if (hostname === "soundcloud.com" || hostname === "api.soundcloud.com" || hostname === "api-v2.soundcloud.com") {
    return "soundcloud";
  }

  if (hostname === "tidal.com" || hostname.endsWith(".tidal.com")) {
    return "tidal";
  }

  if (isYouTubeHostname(hostname)) {
    return "youtube";
  }

  throw new Error("Unsupported catalog URL provider");
}

function mapCatalogError(error: unknown) {
  if (error instanceof TidalRateLimitError) {
    return status(429, {
      code: "TIDAL_RATE_LIMIT",
      detail: error.message
    });
  }

  if (error instanceof TidalAccountFlaggedError) {
    return status(403, {
      code: "TIDAL_ACCOUNT_FLAGGED",
      detail: error.message
    });
  }

  if (error instanceof TidalAuthError) {
    return status(502, {
      code: "TIDAL_AUTH_FAILED",
      detail: error.message
    });
  }

  if (error instanceof TidalApiError) {
    if (error.message.includes("API error 404")) {
      return status(404, {
        code: "CATALOG_NOT_FOUND",
        detail: error.message
      });
    }

    if (error.message.includes("API error 400")) {
      return status(400, {
        code: "CATALOG_BAD_REQUEST",
        detail: error.message
      });
    }

    return status(502, {
      code: "TIDAL_API_ERROR",
      detail: error.message
    });
  }

  if (error instanceof ProviderNotConfiguredError) {
    return status(501, {
      code: "CATALOG_PROVIDER_NOT_CONFIGURED",
      detail: error.message
    });
  }

  if (error instanceof ProviderUnsupportedCatalogOperationError) {
    return status(501, {
      code: "CATALOG_OPERATION_NOT_IMPLEMENTED",
      detail: error.message
    });
  }

  if (error instanceof SoundCloudConfigError) {
    return status(501, {
      code: "SOUNDCLOUD_NOT_CONFIGURED",
      detail: error.message
    });
  }

  if (error instanceof SoundCloudUnsupportedCatalogOperationError) {
    return status(501, {
      code: "SOUNDCLOUD_CATALOG_OPERATION_NOT_IMPLEMENTED",
      detail: error.message
    });
  }

  if (error instanceof SoundCloudApiError) {
    return status(error.status === 404 ? 404 : 502, {
      code: "SOUNDCLOUD_API_ERROR",
      detail: error.message
    });
  }

  if (error instanceof YouTubeUnsupportedCatalogOperationError) {
    if (error.message.includes("URL did not resolve")) {
      return status(400, {
        code: "CATALOG_BAD_REQUEST",
        detail: error.message
      });
    }

    return status(501, {
      code: "YOUTUBE_CATALOG_OPERATION_NOT_IMPLEMENTED",
      detail: error.message
    });
  }

  if (error instanceof YouTubeApiError) {
    return status(error.status === 404 ? 404 : 502, {
      code: "YOUTUBE_API_ERROR",
      detail: error.message
    });
  }

  return status(500, {
    code: "CATALOG_INTERNAL_ERROR",
    detail: error instanceof Error ? error.message : "Unknown catalog error"
  });
}

const catalogErrorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  429: ErrorResponseSchema,
  500: ErrorResponseSchema,
  501: ErrorResponseSchema,
  502: ErrorResponseSchema
};

export const catalogRoutes = new Elysia<"/catalog", AppSingleton>({ prefix: "/catalog", normalize: "exactMirror" })
  .get("/bot/search", async ({ query, services, request }) => {
    const botAuth = await requireBotUser(services.authService, request.headers);
    if (botAuth.error) return botAuth.error;

    try {
      const provider = catalogProvider(query.provider as ProviderName | undefined);
      const data = await services.providerRegistry.getCatalogClient(provider).searchResults(query.q, {
        explicit: query.explicit,
        limit: query.limit
      });
      return catalogQuery(provider, query.q, data);
    } catch (error) {
      return mapCatalogError(error);
    }
  }, {
    query: t.Object({
      q: t.String({ minLength: 1 }),
      explicit: t.Optional(t.Boolean()),
      limit: t.Optional(t.Number({ minimum: 1, maximum: 100 })),
      provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
    })
  })
  .get("/bot/albums/:id/tracks", async ({ params, query, services, request }) => {
    const botAuth = await requireBotUser(services.authService, request.headers);
    if (botAuth.error) return botAuth.error;

    try {
      const provider = catalogProvider(query.provider as ProviderName | undefined);
      const data = await services.providerRegistry.getCatalogClient(provider).getAlbumTracks(params.id, { cursor: query.cursor });
      return catalogItem(provider, params.id, data);
    } catch (error) {
      return mapCatalogError(error);
    }
  }, {
    params: t.Object({
      id: t.String({ minLength: 1 })
    }),
    query: t.Object({
      provider: t.Optional(t.UnionEnum(PROVIDER_NAMES)),
      cursor: t.Optional(t.String({ minLength: 1 }))
    })
  })
  .get("/bot/artists/:id/tracks", async ({ params, query, services, request }) => {
    const botAuth = await requireBotUser(services.authService, request.headers);
    if (botAuth.error) return botAuth.error;

    try {
      const provider = catalogProvider(query.provider as ProviderName | undefined);
      const data = await services.providerRegistry.getCatalogClient(provider).getArtistTracks(params.id, {
        cursor: query.cursor,
        limit: query.limit
      });
      return catalogItem(provider, params.id, data);
    } catch (error) {
      return mapCatalogError(error);
    }
  }, {
    params: t.Object({
      id: t.String({ minLength: 1 })
    }),
    query: t.Object({
      provider: t.Optional(t.UnionEnum(PROVIDER_NAMES)),
      cursor: t.Optional(t.String({ minLength: 1 })),
      limit: t.Optional(t.Number({ minimum: 1, maximum: 100 }))
    })
  })
  .guard(
    {
      beforeHandle: requireSession
    },
    (guarded) =>
      guarded.get("/providers/access", async ({ services, request }) => {
        const rawToken = getSessionTokenFromRequest(request.headers);
        const session = rawToken ? await services.authService.me(rawToken) : null;
        if (!session) {
          return status(401, { detail: "Invalid or expired token" });
        }

        return {
          providers: PROVIDER_NAMES.map((provider) =>
            services.authorizationService.providerAccessFor(session, provider as ProviderName)
          )
        };
      }, {
        response: {
          200: t.Object({
            providers: t.Array(ProviderAccessSchema)
          }),
          401: ErrorResponseSchema
        }
      })
      .get("/resolve", async ({ query, services }) => {
        try {
          const provider = resolveProviderFromUrl(query.url);
          return await services.providerRegistry.getCatalogClient(provider).resolveUrl(query.url);
        } catch (error) {
          if (error instanceof Error && (
            error.message === "Invalid URL"
            || error.message === "Unsupported catalog URL provider"
            || error.message === "Invalid TIDAL URL"
            || error.message === "URL is not a TIDAL URL"
            || error.message === "Unsupported TIDAL catalog URL"
          )) {
            return status(400, {
              code: "CATALOG_BAD_REQUEST",
              detail: error.message
            });
          }

          if (error instanceof YouTubeApiError) {
            logger.warn("YouTube catalog URL resolve failed", {
              url: query.url,
              status: error.status,
              error: error.message
            });
          }

          return mapCatalogError(error);
        }
      }, {
        query: t.Object({
          url: t.String({ minLength: 1 })
        }),
        response: {
          200: CatalogResolveResultSchema,
          ...catalogErrorResponses
        }
      })
      .get("/search/suggestions", async ({ query, services }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).searchSuggestion(query.q, query.explicit);
          return catalogQuery(provider, query.q, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        query: t.Object({
          q: t.String({ minLength: 1 }),
          explicit: t.Optional(t.Boolean()),
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogQueryResponse(SearchSuggestionsSchema),
          ...catalogErrorResponses
        }
      })
      .get("/search", async ({ query, services }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).searchResults(query.q, {
            explicit: query.explicit,
            limit: query.limit
          });
          return catalogQuery(provider, query.q, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        query: t.Object({
          q: t.String({ minLength: 1 }),
          explicit: t.Optional(t.Boolean()),
          limit: t.Optional(t.Number({ minimum: 1, maximum: 100 })),
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogQueryResponse(SearchResultsSchema),
          ...catalogErrorResponses
        }
      })
      .get("/artists", async ({ query, services }) => {
        const ids = parseList(query.ids);
        if (ids.length === 0) {
          return status(400, {
            code: "CATALOG_BAD_REQUEST",
            detail: "ids must include at least one artist id"
          });
        }

        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getArtists(ids, {
            include: parseList(query.include)
          });
          return catalogBatch(provider, ids, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        query: t.Object({
          ids: t.String({ minLength: 1 }),
          include: t.Optional(t.String({ minLength: 1 })),
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogBatchResponse(t.Array(ArtistDetailSchema)),
          ...catalogErrorResponses
        }
      })
      .get("/albums", async ({ query, services }) => {
        const ids = parseList(query.ids);
        const barcodeIds = parseList(query.barcodeIds);
        if (ids.length === 0 && barcodeIds.length === 0) {
          return status(400, {
            code: "CATALOG_BAD_REQUEST",
            detail: "ids or barcodeIds must include at least one album identifier"
          });
        }

        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const requestedIds = ids.length > 0 ? ids : barcodeIds;
          const data = await services.providerRegistry.getCatalogClient(provider).getAlbums(ids, {
            barcodeIds,
            include: parseList(query.include)
          });
          return catalogBatch(provider, requestedIds, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        query: t.Object({
          ids: t.Optional(t.String({ minLength: 1 })),
          barcodeIds: t.Optional(t.String({ minLength: 1 })),
          include: t.Optional(t.String({ minLength: 1 })),
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogBatchResponse(t.Array(AlbumDetailSchema)),
          ...catalogErrorResponses
        }
      })
      .get("/tracks", async ({ query, services }) => {
        const ids = parseList(query.ids);
        if (ids.length === 0) {
          return status(400, {
            code: "CATALOG_BAD_REQUEST",
            detail: "ids must include at least one track id"
          });
        }

        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getTracks(ids, {
            include: parseList(query.include)
          });
          return catalogBatch(provider, ids, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        query: t.Object({
          ids: t.String({ minLength: 1 }),
          include: t.Optional(t.String({ minLength: 1 })),
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogBatchResponse(t.Array(TrackDetailSchema)),
          ...catalogErrorResponses
        }
      })
      .get("/artwork-palette", async ({ query }) => {
        try {
          return await getArtworkPalette(query.url);
        } catch (error) {
          if (error instanceof ArtworkPaletteValidationError) {
            return status(400, {
              code: "CATALOG_BAD_REQUEST",
              detail: error.message
            });
          }

          if (error instanceof ArtworkPaletteFetchError || error instanceof ArtworkPaletteDecodeError) {
            return status(502, {
              code: "ARTWORK_PALETTE_FAILED",
              detail: error.message
            });
          }

          return mapCatalogError(error);
        }
      }, {
        query: t.Object({
          url: t.String({ minLength: 1 })
        }),
        response: {
          200: ArtworkPaletteResponseSchema,
          ...catalogErrorResponses
        }
      })
      .get("/artworks/:id", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getArtwork(params.id);
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogItemResponse(ArtworkSummarySchema),
          ...catalogErrorResponses
        }
      })
      .get("/artists/:id", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getArtist(params.id);
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogItemResponse(ArtistDetailSchema),
          ...catalogErrorResponses
        }
      })
      .get("/artists/:id/albums", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getArtistAlbums(params.id, {
            cursor: query.cursor,
            include: parseList(query.include)
          });
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES)),
          cursor: t.Optional(t.String({ minLength: 1 })),
          include: t.Optional(t.String({ minLength: 1 }))
        }),
        response: {
          200: catalogItemResponse(t.Array(AlbumSummarySchema)),
          ...catalogErrorResponses
        }
      })
      .get("/artists/:id/tracks", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getArtistTracks(params.id, {
            cursor: query.cursor,
            include: parseList(query.include),
            limit: query.limit
          });
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES)),
          cursor: t.Optional(t.String({ minLength: 1 })),
          include: t.Optional(t.String({ minLength: 1 })),
          limit: t.Optional(t.Number({ minimum: 1, maximum: 100 }))
        }),
        response: {
          200: catalogItemResponse(t.Array(TrackSummarySchema)),
          ...catalogErrorResponses
        }
      })
      .get("/artists/:id/likes", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getArtistLikedTracks(params.id, {
            cursor: query.cursor,
            limit: query.limit
          });
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES)),
          cursor: t.Optional(t.String({ minLength: 1 })),
          limit: t.Optional(t.Number({ minimum: 1, maximum: 100 }))
        }),
        response: {
          200: catalogItemResponse(t.Array(TrackSummarySchema)),
          ...catalogErrorResponses
        }
      })
      .get("/artists/:id/followings", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getArtistFollowings(params.id, {
            cursor: query.cursor,
            limit: query.limit
          });
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES)),
          cursor: t.Optional(t.String({ minLength: 1 })),
          limit: t.Optional(t.Number({ minimum: 1, maximum: 100 }))
        }),
        response: {
          200: catalogItemResponse(t.Array(ArtistSummarySchema)),
          ...catalogErrorResponses
        }
      })
      .get("/artists/:id/reposts", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getArtistReposts(params.id, {
            cursor: query.cursor,
            limit: query.limit
          });
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES)),
          cursor: t.Optional(t.String({ minLength: 1 })),
          limit: t.Optional(t.Number({ minimum: 1, maximum: 100 }))
        }),
        response: {
          200: catalogItemResponse(t.Array(TrackSummarySchema)),
          ...catalogErrorResponses
        }
      })
      .get("/artists/:id/biography", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getArtistBiography(params.id);
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogItemResponse(ArtistBiographySchema),
          ...catalogErrorResponses
        }
      })
      .get("/albums/:id", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getAlbum(params.id);
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogItemResponse(AlbumDetailSchema),
          ...catalogErrorResponses
        }
      })
      .get("/albums/:id/tracks", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getAlbumTracks(params.id, {
            cursor: query.cursor,
            include: parseList(query.include)
          });
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES)),
          cursor: t.Optional(t.String({ minLength: 1 })),
          include: t.Optional(t.String({ minLength: 1 }))
        }),
        response: {
          200: catalogItemResponse(t.Array(TrackSummarySchema)),
          ...catalogErrorResponses
        }
      })
      .get("/playlists/:id", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getPlaylist(params.id);
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogItemResponse(CatalogPlaylistDetailSchema),
          ...catalogErrorResponses
        }
      })
      .get("/tracks/:id", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getTrack(params.id);
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogItemResponse(TrackDetailSchema),
          ...catalogErrorResponses
        }
      })
      .get("/tracks/:id/related", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await services.providerRegistry.getCatalogClient(provider).getTrackRelated(params.id, {
            cursor: query.cursor,
            limit: query.limit
          });
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES)),
          cursor: t.Optional(t.String({ minLength: 1 })),
          limit: t.Optional(t.Number({ minimum: 1, maximum: 100 }))
        }),
        response: {
          200: catalogItemResponse(t.Array(TrackSummarySchema)),
          ...catalogErrorResponses
        }
      })
      .get("/tracks/:id/lyrics", async ({ params, services, query }) => {
        try {
          const provider = catalogProvider(query.provider as ProviderName | undefined);
          const data = await getLyricsWithFallback(services.providerRegistry, provider, params.id);
          if (!data) {
            return status(404, {
              code: "CATALOG_NOT_FOUND",
              detail: "No lyrics found for this track"
            });
          }
          return catalogItem(provider, params.id, data);
        } catch (error) {
          return mapCatalogError(error);
        }
      }, {
        params: t.Object({
          id: t.String({ minLength: 1 })
        }),
        query: t.Object({
          provider: t.Optional(t.UnionEnum(PROVIDER_NAMES))
        }),
        response: {
          200: catalogItemResponse(TrackLyricsSchema),
          ...catalogErrorResponses
        }
      })
  );
