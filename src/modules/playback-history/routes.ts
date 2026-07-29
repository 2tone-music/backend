import Elysia, { status, t } from "elysia";
import type { AppSingleton } from "../../core/app-types";
import { PROVIDER_NAMES, type ProviderName } from "../../providers";
import {
  ErrorResponseSchema,
  PlaybackHistoryEntrySchema,
  PlaybackHistoryStatsSchema,
  PlaybackHistorySummarySchema,
  PlaybackHistoryTopArtistSchema,
  PlaybackHistoryTopTrackSchema,
  PlaybackProgressAcceptedSchema
} from "../../types/response-schemas";
import { getSessionTokenFromRequest, requireSession } from "../auth";
import { PlaybackHistoryValidationError } from "./service";
import type { PlaybackProgressInput } from "./types";

async function currentSession({ request, services }: Pick<AppSingleton["decorator"], "services"> & { request: Request }) {
  const rawToken = getSessionTokenFromRequest(request.headers);
  return rawToken ? services.authService.me(rawToken) : null;
}

function mapHistoryError(error: unknown) {
  if (error instanceof PlaybackHistoryValidationError) {
    return status(400, {
      code: "PLAYBACK_HISTORY_VALIDATION_ERROR",
      detail: error.message
    });
  }

  return status(500, {
    code: "PLAYBACK_HISTORY_INTERNAL_ERROR",
    detail: error instanceof Error ? error.message : "Unknown playback history error"
  });
}

const historyErrorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  500: ErrorResponseSchema
};

export const playbackHistoryRoutes = new Elysia<"/history", AppSingleton>({ prefix: "/history", normalize: "exactMirror" })
  .guard(
    {
      beforeHandle: requireSession
    },
    (guarded) =>
      guarded
        .get("/settings", async ({ services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          return {
            playbackHistoryEnabled: session.playbackHistoryEnabled
          };
        }, {
          response: {
            200: t.Object({ playbackHistoryEnabled: t.Boolean() }),
            401: ErrorResponseSchema
          }
        })
        .patch("/settings", async ({ body, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          return services.playbackHistoryService.setHistoryEnabled(session.userId, body.playbackHistoryEnabled);
        }, {
          body: t.Object({
            playbackHistoryEnabled: t.Boolean()
          }),
          response: {
            200: t.Object({ playbackHistoryEnabled: t.Boolean() }),
            401: ErrorResponseSchema
          }
        })
        .post("/playback/events", async ({ body, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          try {
            return await services.playbackHistoryService.recordProgress(session, body as PlaybackProgressInput);
          } catch (error) {
            return mapHistoryError(error);
          }
        }, {
          body: t.Object({
            playbackSessionId: t.String({ minLength: 1, maxLength: 80 }),
            track: t.Object({
              ref: t.Object({
                provider: t.UnionEnum(PROVIDER_NAMES),
                id: t.String({ minLength: 1 })
              })
            }),
            startedAt: t.Optional(t.String()),
            completed: t.Optional(t.Boolean()),
            listenedMs: t.Optional(t.Number({ minimum: 0 })),
            positionMs: t.Optional(t.Number({ minimum: 0 })),
            durationMs: t.Number({ minimum: 1 }),
            source: t.Optional(t.String({ maxLength: 80 }))
          }),
          response: {
            200: PlaybackProgressAcceptedSchema,
            ...historyErrorResponses
          }
        })
        .get("/playback/recent", async ({ query, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          return {
            history: await services.playbackHistoryService.recent(session.userId, query.limit)
          };
        }, {
          query: t.Object({
            limit: t.Optional(t.Number({ minimum: 1, maximum: 100 }))
          }),
          response: {
            200: t.Object({ history: t.Array(PlaybackHistoryEntrySchema) }),
            401: ErrorResponseSchema
          }
        })
        .get("/playback/summary", async ({ query, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          try {
            return {
              summary: await services.playbackHistoryService.summary(session.userId, query)
            };
          } catch (error) {
            return mapHistoryError(error);
          }
        }, {
          query: t.Object({
            from: t.Optional(t.String({ minLength: 1 })),
            to: t.Optional(t.String({ minLength: 1 }))
          }),
          response: {
            200: t.Object({ summary: PlaybackHistorySummarySchema }),
            ...historyErrorResponses
          }
        })
        .get("/playback/top/tracks", async ({ query, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          try {
            return {
              tracks: await services.playbackHistoryService.topTracks(session.userId, query)
            };
          } catch (error) {
            return mapHistoryError(error);
          }
        }, {
          query: t.Object({
            from: t.Optional(t.String({ minLength: 1 })),
            to: t.Optional(t.String({ minLength: 1 })),
            limit: t.Optional(t.Number({ minimum: 1, maximum: 100 }))
          }),
          response: {
            200: t.Object({ tracks: t.Array(PlaybackHistoryTopTrackSchema) }),
            ...historyErrorResponses
          }
        })
        .get("/playback/top/artists", async ({ query, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          try {
            return {
              artists: await services.playbackHistoryService.topArtists(session.userId, query)
            };
          } catch (error) {
            return mapHistoryError(error);
          }
        }, {
          query: t.Object({
            from: t.Optional(t.String({ minLength: 1 })),
            to: t.Optional(t.String({ minLength: 1 })),
            limit: t.Optional(t.Number({ minimum: 1, maximum: 100 }))
          }),
          response: {
            200: t.Object({ artists: t.Array(PlaybackHistoryTopArtistSchema) }),
            ...historyErrorResponses
          }
        })
        .get("/playback/:provider/:id/stats", async ({ params, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          return {
            stats: await services.playbackHistoryService.trackStats(
              session.userId,
              params.provider as ProviderName,
              params.id
            )
          };
        }, {
          params: t.Object({
            provider: t.UnionEnum(PROVIDER_NAMES),
            id: t.String({ minLength: 1 })
          }),
          response: {
            200: t.Object({ stats: PlaybackHistoryStatsSchema }),
            401: ErrorResponseSchema
          }
        })
  );
