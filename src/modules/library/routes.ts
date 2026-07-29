import Elysia, { status, t } from "elysia";
import type { AppSingleton } from "../../core/app-types";
import { PROVIDER_NAMES, type ProviderName } from "../../providers";
import {
  ErrorResponseSchema,
  LikedTracksCountResponseSchema,
  LikedTracksContainsManyResponseSchema,
  LikedTracksContainsResponseSchema,
  LikedTracksPageSchema,
  TrackLikeResponseSchema,
  TrackUnlikeResponseSchema
} from "../../types/response-schemas";
import { getSessionTokenFromRequest, requireSession } from "../auth";
import { LibraryValidationError } from "./service";

async function currentSession({ request, services }: Pick<AppSingleton["decorator"], "services"> & { request: Request }) {
  const rawToken = getSessionTokenFromRequest(request.headers);
  return rawToken ? services.authService.me(rawToken) : null;
}

function mapLibraryError(error: unknown) {
  if (error instanceof LibraryValidationError) {
    return status(400, {
      code: "LIBRARY_VALIDATION_ERROR",
      detail: error.message
    });
  }

  return status(500, {
    code: "LIBRARY_INTERNAL_ERROR",
    detail: error instanceof Error ? error.message : "Unknown library error"
  });
}

const libraryErrorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  500: ErrorResponseSchema
};

export const libraryRoutes = new Elysia<"/library", AppSingleton>({ prefix: "/library", normalize: "exactMirror" })
  .guard(
    {
      beforeHandle: requireSession
    },
    (guarded) =>
      guarded
        .get("/tracks/liked", async ({ query, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          return services.libraryService.listLikedTracks(session.userId, query.limit, query.cursor);
        }, {
          query: t.Object({
            limit: t.Optional(t.Number({ minimum: 1, maximum: 100 })),
            cursor: t.Optional(t.String({ minLength: 1 }))
          }),
          response: {
            200: LikedTracksPageSchema,
            401: ErrorResponseSchema
          }
        })
        .get("/tracks/liked/count", async ({ services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          return services.libraryService.countLikedTracks(session.userId);
        }, {
          response: {
            200: LikedTracksCountResponseSchema,
            401: ErrorResponseSchema
          }
        })
        .put("/tracks/:provider/:id/like", async ({ params, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          try {
            return await services.libraryService.likeTrack(
              session.userId,
              params.provider as ProviderName,
              params.id
            );
          } catch (error) {
            return mapLibraryError(error);
          }
        }, {
          params: t.Object({
            provider: t.UnionEnum(PROVIDER_NAMES),
            id: t.String({ minLength: 1 })
          }),
          response: {
            200: TrackLikeResponseSchema,
            ...libraryErrorResponses
          }
        })
        .delete("/tracks/:provider/:id/like", async ({ params, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          try {
            return await services.libraryService.unlikeTrack(
              session.userId,
              params.provider as ProviderName,
              params.id
            );
          } catch (error) {
            return mapLibraryError(error);
          }
        }, {
          params: t.Object({
            provider: t.UnionEnum(PROVIDER_NAMES),
            id: t.String({ minLength: 1 })
          }),
          response: {
            200: TrackUnlikeResponseSchema,
            ...libraryErrorResponses
          }
        })
        .get("/tracks/:provider/:id/liked", async ({ params, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          try {
            return await services.libraryService.contains(
              session.userId,
              params.provider as ProviderName,
              params.id
            );
          } catch (error) {
            return mapLibraryError(error);
          }
        }, {
          params: t.Object({
            provider: t.UnionEnum(PROVIDER_NAMES),
            id: t.String({ minLength: 1 })
          }),
          response: {
            200: LikedTracksContainsResponseSchema,
            ...libraryErrorResponses
          }
        })
        .post("/tracks/liked/contains", async ({ body, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          try {
            return {
              liked: await services.libraryService.containsMany(session.userId, body.tracks)
            };
          } catch (error) {
            return mapLibraryError(error);
          }
        }, {
          body: t.Object({
            tracks: t.Array(t.Object({
              provider: t.UnionEnum(PROVIDER_NAMES),
              id: t.String({ minLength: 1 })
            }), { maxItems: 2000 })
          }),
          response: {
            200: LikedTracksContainsManyResponseSchema,
            ...libraryErrorResponses
          }
        })
  );
