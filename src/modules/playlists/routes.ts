import Elysia, { status, t } from "elysia";
import type { AppSingleton } from "../../core/app-types";
import { PROVIDER_NAMES } from "../../providers";
import {
  ErrorResponseSchema,
  PlaylistDetailSchema,
  PlaylistSchema
} from "../../types/response-schemas";
import { getSessionTokenFromRequest, requireSession } from "../auth";
import { PLAYLIST_BULK_ADD_MAX_TRACKS, PLAYLIST_COVER_MAX_BYTES, PlaylistNotFoundError, PlaylistValidationError } from "./service";
import type { AddPlaylistTrackInput, BulkAddPlaylistTracksInput, ReorderPlaylistTrackInput } from "./types";

function parseId(value: string) {
  if (!/^\d+$/.test(value)) {
    return null;
  }

  const id = Number.parseInt(value, 10);
  return Number.isFinite(id) && id > 0 ? id : null;
}

async function currentSession({ request, services }: Pick<AppSingleton["decorator"], "services"> & { request: Request }) {
  const rawToken = getSessionTokenFromRequest(request.headers);
  return rawToken ? services.authService.me(rawToken) : null;
}

function mapPlaylistError(error: unknown) {
  if (error instanceof PlaylistNotFoundError) {
    return status(404, {
      code: "PLAYLIST_NOT_FOUND",
      detail: error.message
    });
  }

  if (error instanceof PlaylistValidationError) {
    if (error.message.toLowerCase().includes("too large")) {
      return status(413, {
        code: "PLAYLIST_UPLOAD_TOO_LARGE",
        detail: error.message
      });
    }

    return status(400, {
      code: "PLAYLIST_VALIDATION_ERROR",
      detail: error.message
    });
  }

  return status(500, {
    code: "PLAYLIST_INTERNAL_ERROR",
    detail: error instanceof Error ? error.message : "Unknown playlist error"
  });
}

const playlistErrorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  404: ErrorResponseSchema,
  413: ErrorResponseSchema,
  500: ErrorResponseSchema
};

function checkContentLength(headers: Headers, maxBytes: number) {
  const contentLength = Number.parseInt(headers.get("content-length") ?? "", 10);
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return status(413, {
      code: "PLAYLIST_UPLOAD_TOO_LARGE",
      detail: "Cover file is too large. Max size is 1 MB"
    });
  }

  return null;
}

function isFileUpload(value: unknown): value is File {
  return typeof File !== "undefined" && value instanceof File;
}

async function readCoverUpload(request: Request) {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
    return {
      bytes: new Uint8Array(await request.arrayBuffer()),
      mimeType: contentType,
      fileName: request.headers.get("x-file-name") ?? "cover"
    };
  }

  const form = await request.formData();
  const field = form.get("file") ?? form.get("cover") ?? [...form.values()].find(isFileUpload);
  if (!isFileUpload(field)) {
    throw new PlaylistValidationError("Missing cover file upload");
  }

  return {
    bytes: new Uint8Array(await field.arrayBuffer()),
    mimeType: field.type,
    fileName: field.name || "cover"
  };
}

export const playlistsRoutes = new Elysia<"/playlists", AppSingleton>({ prefix: "/playlists", normalize: "exactMirror" })
  .guard(
    {
      beforeHandle: requireSession
    },
    (guarded) =>
      guarded
        .get("/", async ({ services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          return {
            playlists: await services.playlistsService.listOwned(session.userId)
          };
        }, {
          response: {
            200: t.Object({ playlists: t.Array(PlaylistSchema) }),
            401: ErrorResponseSchema
          }
        })
        .get("/public", async ({ query, services }) => {
          return {
            playlists: await services.playlistsService.searchPublic(query.q)
          };
        }, {
          query: t.Object({
            q: t.Optional(t.String({ minLength: 1, maxLength: 160 }))
          }),
          response: {
            200: t.Object({ playlists: t.Array(PlaylistSchema) })
          }
        })
        .post("/", async ({ body, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          try {
            const playlist = await services.playlistsService.create(session.userId, body);
            return status(201, { playlist });
          } catch (error) {
            return mapPlaylistError(error);
          }
        }, {
          body: t.Object({
            name: t.String({ minLength: 1, maxLength: 160 }),
            description: t.Optional(t.String({ maxLength: 2000 })),
            isPublic: t.Optional(t.Boolean())
          }),
          response: {
            201: t.Object({ playlist: PlaylistDetailSchema }),
            ...playlistErrorResponses
          }
        })
        .get("/:id", async ({ params, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          const playlistId = parseId(params.id);
          if (!playlistId) return status(400, { code: "PLAYLIST_BAD_ID", detail: "Invalid playlist id" });

          try {
            const playlist = await services.playlistsService.getAccessible(playlistId, session.userId);
            return { playlist };
          } catch (error) {
            return mapPlaylistError(error);
          }
        }, {
          params: t.Object({
            id: t.String({ minLength: 1 })
          }),
          response: {
            200: t.Object({ playlist: PlaylistDetailSchema }),
            ...playlistErrorResponses
          }
        })
        .patch("/:id", async ({ params, body, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          const playlistId = parseId(params.id);
          if (!playlistId) return status(400, { code: "PLAYLIST_BAD_ID", detail: "Invalid playlist id" });

          try {
            const playlist = await services.playlistsService.update(playlistId, session.userId, body);
            return { playlist };
          } catch (error) {
            return mapPlaylistError(error);
          }
        }, {
          params: t.Object({
            id: t.String({ minLength: 1 })
          }),
          body: t.Object({
            name: t.Optional(t.String({ minLength: 1, maxLength: 160 })),
            description: t.Optional(t.Nullable(t.String({ maxLength: 2000 }))),
            isPublic: t.Optional(t.Boolean())
          }),
          response: {
            200: t.Object({ playlist: PlaylistDetailSchema }),
            ...playlistErrorResponses
          }
        })
        .delete("/:id", async ({ params, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          const playlistId = parseId(params.id);
          if (!playlistId) return status(400, { code: "PLAYLIST_BAD_ID", detail: "Invalid playlist id" });

          try {
            await services.playlistsService.delete(playlistId, session.userId);
            return status(204);
          } catch (error) {
            return mapPlaylistError(error);
          }
        }, {
          params: t.Object({
            id: t.String({ minLength: 1 })
          }),
          response: {
            204: t.Void(),
            ...playlistErrorResponses
          }
        })
        .put("/:id/cover", async ({ params, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          const lengthError = checkContentLength(request.headers, PLAYLIST_COVER_MAX_BYTES);
          if (lengthError) return lengthError;

          const playlistId = parseId(params.id);
          if (!playlistId) return status(400, { code: "PLAYLIST_BAD_ID", detail: "Invalid playlist id" });

          try {
            const upload = await readCoverUpload(request);
            const playlist = await services.playlistsService.setCover(playlistId, session.userId, upload);
            return { playlist };
          } catch (error) {
            return mapPlaylistError(error);
          }
        }, {
          params: t.Object({
            id: t.String({ minLength: 1 })
          }),
          response: {
            200: t.Object({ playlist: PlaylistDetailSchema }),
            ...playlistErrorResponses
          }
        })
        .delete("/:id/cover", async ({ params, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          const playlistId = parseId(params.id);
          if (!playlistId) return status(400, { code: "PLAYLIST_BAD_ID", detail: "Invalid playlist id" });

          try {
            const playlist = await services.playlistsService.clearCover(playlistId, session.userId);
            return { playlist };
          } catch (error) {
            return mapPlaylistError(error);
          }
        }, {
          params: t.Object({
            id: t.String({ minLength: 1 })
          }),
          response: {
            200: t.Object({ playlist: PlaylistDetailSchema }),
            ...playlistErrorResponses
          }
        })
        .post("/:id/tracks", async ({ params, body, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          const playlistId = parseId(params.id);
          if (!playlistId) return status(400, { code: "PLAYLIST_BAD_ID", detail: "Invalid playlist id" });

          try {
            const playlist = await services.playlistsService.addTrack(
              playlistId,
              session.userId,
              body as AddPlaylistTrackInput
            );
            return status(201, { playlist });
          } catch (error) {
            return mapPlaylistError(error);
          }
        }, {
          params: t.Object({
            id: t.String({ minLength: 1 })
          }),
          body: t.Object({
            track: t.Object({
              ref: t.Object({
                provider: t.UnionEnum(PROVIDER_NAMES),
                id: t.String({ minLength: 1 }),
                url: t.Optional(t.String())
              })
            }, { additionalProperties: true }),
            position: t.Optional(t.Number({ minimum: 1 }))
          }),
          response: {
            201: t.Object({ playlist: PlaylistDetailSchema }),
            ...playlistErrorResponses
          }
        })
        .post("/:id/tracks/bulk", async ({ params, body, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          const playlistId = parseId(params.id);
          if (!playlistId) return status(400, { code: "PLAYLIST_BAD_ID", detail: "Invalid playlist id" });

          try {
            const result = await services.playlistsService.bulkAddTracks(
              playlistId,
              session.userId,
              body as BulkAddPlaylistTracksInput
            );
            return status(201, result);
          } catch (error) {
            return mapPlaylistError(error);
          }
        }, {
          params: t.Object({
            id: t.String({ minLength: 1 })
          }),
          body: t.Object({
            tracks: t.Optional(t.Array(t.Object({
              ref: t.Object({
                provider: t.UnionEnum(PROVIDER_NAMES),
                id: t.String({ minLength: 1 }),
                url: t.Optional(t.String())
              })
            }), { minItems: 1, maxItems: PLAYLIST_BULK_ADD_MAX_TRACKS })),
            source: t.Optional(t.Union([
              t.Object({
                type: t.Literal("album"),
                provider: t.UnionEnum(PROVIDER_NAMES),
                id: t.String({ minLength: 1 })
              }),
              t.Object({
                type: t.Literal("playlist"),
                id: t.String({ minLength: 1 })
              })
            ])),
            onDuplicate: t.Optional(t.UnionEnum(["skip", "add"]))
          }),
          response: {
            201: t.Object({
              playlist: PlaylistDetailSchema,
              added: t.Number(),
              skippedDuplicates: t.Number()
            }),
            ...playlistErrorResponses
          }
        })
        .delete("/:id/tracks/:itemId", async ({ params, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          const playlistId = parseId(params.id);
          const itemId = parseId(params.itemId);
          if (!playlistId || !itemId) return status(400, { code: "PLAYLIST_BAD_ID", detail: "Invalid playlist or item id" });

          try {
            const playlist = await services.playlistsService.removeTrack(playlistId, session.userId, itemId);
            return { playlist };
          } catch (error) {
            return mapPlaylistError(error);
          }
        }, {
          params: t.Object({
            id: t.String({ minLength: 1 }),
            itemId: t.String({ minLength: 1 })
          }),
          response: {
            200: t.Object({ playlist: PlaylistDetailSchema }),
            ...playlistErrorResponses
          }
        })
        .put("/:id/tracks/order", async ({ params, body, services, request }) => {
          const session = await currentSession({ services, request });
          if (!session) return status(401, { detail: "Invalid or expired token" });

          const playlistId = parseId(params.id);
          if (!playlistId) return status(400, { code: "PLAYLIST_BAD_ID", detail: "Invalid playlist id" });

          try {
            const playlist = await services.playlistsService.reorderTracks(
              playlistId,
              session.userId,
              body.items as ReorderPlaylistTrackInput[]
            );
            return { playlist };
          } catch (error) {
            return mapPlaylistError(error);
          }
        }, {
          params: t.Object({
            id: t.String({ minLength: 1 })
          }),
          body: t.Object({
            items: t.Array(t.Object({
              itemId: t.String({ minLength: 1 }),
              position: t.Number({ minimum: 1 })
            }), { minItems: 1 })
          }),
          response: {
            200: t.Object({ playlist: PlaylistDetailSchema }),
            ...playlistErrorResponses
          }
        })
  );
