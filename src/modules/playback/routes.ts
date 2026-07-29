import Elysia, { status, t } from "elysia";
import type { AppSingleton } from "../../core/app-types";
import { ProviderNotConfiguredError, PROVIDER_NAMES, type ProviderName } from "../../providers";
import {
  ErrorResponseSchema,
  PlaybackLeaseSchema
} from "../../types/response-schemas";
import { AuthorizationDeniedError } from "../authorization";
import { MemoryRateLimiter } from "../../lib/rate-limit";
import {
  SoundCloudApiError,
  SoundCloudConfigError,
  SoundCloudPlaybackError
} from "../../providers/soundcloud";
import {
  TidalAccountFlaggedError,
  TidalApiError,
  TidalAuthError,
  TidalRateLimitError
} from "../../providers/tidal";
import { getSessionTokenFromRequest } from "../auth/routes";
import { requireSession } from "../auth";
import {
  PlaybackError,
  PlaybackRangeNotSatisfiableError
} from "./core";
import { SOUNDCLOUD_QUALITIES, TIDAL_QUALITIES, YOUTUBE_QUALITY_SETTINGS } from "./quality";

const leaseLimiter = new MemoryRateLimiter(12, 60 * 1000);

function optionalEnum<const T extends readonly string[]>(values: T) {
  return t.Optional(t.Union(values.map((value) => t.Literal<T[number]>(value))));
}

function getClientIp(request: Request) {
  const forwardedFor = request.headers.get("x-forwarded-for");
  if (forwardedFor) {
    return forwardedFor.split(",")[0]?.trim() ?? "unknown";
  }

  return request.headers.get("x-real-ip")?.trim() ?? "unknown";
}

function playbackRangeStatus(error: PlaybackRangeNotSatisfiableError) {
  return error.status as 416;
}

function playbackErrorStatus(error: PlaybackError) {
  return error.status as 403 | 404 | 502;
}

function authorizationDeniedStatus(error: AuthorizationDeniedError) {
  return error.status as 403;
}

function mapPlaybackError(error: unknown) {
  if (error instanceof PlaybackRangeNotSatisfiableError) {
    return status(playbackRangeStatus(error), {
      code: error.code,
      detail: error.message,
      totalBytes: error.totalBytes
    });
  }

  if (error instanceof PlaybackError) {
    return status(playbackErrorStatus(error), {
      code: error.code,
      detail: error.message
    });
  }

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
    return status(502, {
      code: "TIDAL_API_ERROR",
      detail: error.message
    });
  }

  if (error instanceof ProviderNotConfiguredError) {
    return status(501, {
      code: "PLAYBACK_PROVIDER_NOT_CONFIGURED",
      detail: error.message
    });
  }

  if (error instanceof SoundCloudConfigError) {
    return status(501, {
      code: "SOUNDCLOUD_NOT_CONFIGURED",
      detail: error.message
    });
  }

  if (error instanceof SoundCloudApiError) {
    return status(error.status === 404 ? 404 : 502, {
      code: "SOUNDCLOUD_API_ERROR",
      detail: error.message
    });
  }

  if (error instanceof SoundCloudPlaybackError) {
    return status(502, {
      code: "SOUNDCLOUD_PLAYBACK_ERROR",
      detail: error.message
    });
  }

  if (error instanceof AuthorizationDeniedError) {
    return status(authorizationDeniedStatus(error), {
      code: error.code,
      detail: error.message
    });
  }

  return status(500, {
    code: "PLAYBACK_INTERNAL_ERROR",
    detail: error instanceof Error ? error.message : "Unknown playback error"
  });
}

const playbackLeaseErrorResponses = {
  400: ErrorResponseSchema,
  401: ErrorResponseSchema,
  403: ErrorResponseSchema,
  404: ErrorResponseSchema,
  416: ErrorResponseSchema,
  429: ErrorResponseSchema,
  500: ErrorResponseSchema,
  501: ErrorResponseSchema,
  502: ErrorResponseSchema
};

type PublicPlaybackLease = {
  provider: ProviderName;
  token: string;
  trackId: string;
  manifestType: "HLS" | "MPEG_DASH" | "FILE";
  manifestUrl: string;
  expiresAt: string;
  previewReason?: string;
  trackPresentation?: string;
  formats?: string[];
};

export const playbackRoutes = new Elysia<"/playback", AppSingleton>({ prefix: "/playback", normalize: "exactMirror" })
  .guard(
    {
      beforeHandle: requireSession
    },
    (guarded) =>
      guarded.put("/settings", async ({ body, request, services }) => {
        const rawToken = getSessionTokenFromRequest(request.headers);
        const session = rawToken ? await services.authService.me(rawToken) : null;

        if (!session) {
          return status(401, { detail: "Invalid or expired token" });
        }

        return services.authService.updatePlaybackQuality(session.userId, {
          tidalQuality: body.tidalQuality,
          soundcloudQuality: body.soundcloudQuality,
          youtubeQuality: body.youtubeQuality
        });
      }, {
        body: t.Object({
          tidalQuality: optionalEnum(TIDAL_QUALITIES),
          soundcloudQuality: optionalEnum(SOUNDCLOUD_QUALITIES),
          youtubeQuality: optionalEnum(YOUTUBE_QUALITY_SETTINGS)
        }),
        response: {
          200: t.Object({
            tidalQuality: t.Nullable(t.String()),
            soundcloudQuality: t.Nullable(t.String()),
            youtubeQuality: t.Nullable(t.String())
          }),
          401: ErrorResponseSchema
        }
      })
      .post("/:provider/tracks/:id/lease", async ({ params, body, request, services }) => {
        const rawToken = getSessionTokenFromRequest(request.headers);
        const session = rawToken ? await services.authService.me(rawToken) : null;

        if (!session) {
          return status(401, { detail: "Invalid or expired token" });
        }

        if (session.status !== "active") {
          return status(403, {
            code: "ACCOUNT_DISABLED",
            detail: "Account is disabled"
          });
        }

        const rateLimit = leaseLimiter.check(`${session.userId}:${getClientIp(request)}`);
        if (!rateLimit.allowed) {
          return status(429, { detail: "Too many playback lease requests", retryAfterSeconds: rateLimit.retryAfterSeconds });
        }

        try {
          const provider = params.provider as ProviderName;
          const providerAccess = services.authorizationService.canUsePlaybackProvider(session, provider);
          if (!providerAccess.allowed) {
            throw new AuthorizationDeniedError(providerAccess.code, providerAccess.detail);
          }

          return await services.providerRegistry.getPlaybackLeaseService(provider).createTrackLease({
            userId: session.userId,
            clientIp: getClientIp(request),
            trackId: params.id,
            request: body ?? undefined
          }) as PublicPlaybackLease;
        } catch (error) {
          return mapPlaybackError(error);
        }
      }, {
        params: t.Object({
          provider: t.UnionEnum(PROVIDER_NAMES),
          id: t.String({ minLength: 1 })
        }),
        body: t.Optional(t.Object({
          manifestType: t.Optional(t.UnionEnum(["HLS", "MPEG_DASH"])),
          formats: t.Optional(t.Array(t.UnionEnum(["HEAACV1", "AACLC", "FLAC", "FLAC_HIRES", "EAC3_JOC"]))),
          uriScheme: t.Optional(t.UnionEnum(["HTTPS", "DATA"])),
          usage: t.Optional(t.UnionEnum(["PLAYBACK", "DOWNLOAD"])),
          adaptive: t.Optional(t.Boolean()),
          shareCode: t.Optional(t.String()),

          quality: t.Optional(t.String({ maxLength: 16 }))
        })),
        response: {
          200: PlaybackLeaseSchema,
          ...playbackLeaseErrorResponses
        }
      })
      .get("/:provider/leases/:token/manifest", async ({ params, request, services }) => {
        const rawToken = getSessionTokenFromRequest(request.headers);
        const session = rawToken ? await services.authService.me(rawToken) : null;
        if (!session) {
          return status(401, { detail: "Invalid or expired token" });
        }

        try {
          const provider = params.provider as ProviderName;
          return await services.providerRegistry.getPlaybackLeaseService(provider).getManifestResponse(params.token, request.headers, session.userId);
        } catch (error) {
          return mapPlaybackError(error);
        }
      }, {
        params: t.Object({
          provider: t.UnionEnum(PROVIDER_NAMES),
          token: t.String({ minLength: 1 })
        })
      })
      .get("/:provider/leases/:token/manifest.m3u8", async ({ params, request, services }) => {
        const rawToken = getSessionTokenFromRequest(request.headers);
        const session = rawToken ? await services.authService.me(rawToken) : null;
        if (!session) {
          return status(401, { detail: "Invalid or expired token" });
        }

        try {
          const provider = params.provider as ProviderName;
          return await services.providerRegistry.getPlaybackLeaseService(provider).getManifestResponse(params.token, request.headers, session.userId);
        } catch (error) {
          return mapPlaybackError(error);
        }
      }, {
        params: t.Object({
          provider: t.UnionEnum(PROVIDER_NAMES),
          token: t.String({ minLength: 1 })
        })
      })
      .head("/:provider/leases/:token/manifest", async ({ params, request, services }) => {
        const rawToken = getSessionTokenFromRequest(request.headers);
        const session = rawToken ? await services.authService.me(rawToken) : null;
        if (!session) {
          return status(401, { detail: "Invalid or expired token" });
        }

        try {
          const provider = params.provider as ProviderName;
          return await services.providerRegistry.getPlaybackLeaseService(provider).getManifestResponse(params.token, request.headers, session.userId);
        } catch (error) {
          return mapPlaybackError(error);
        }
      }, {
        params: t.Object({
          provider: t.UnionEnum(PROVIDER_NAMES),
          token: t.String({ minLength: 1 })
        })
      })
      .head("/:provider/leases/:token/manifest.m3u8", async ({ params, request, services }) => {
        const rawToken = getSessionTokenFromRequest(request.headers);
        const session = rawToken ? await services.authService.me(rawToken) : null;
        if (!session) {
          return status(401, { detail: "Invalid or expired token" });
        }

        try {
          const provider = params.provider as ProviderName;
          return await services.providerRegistry.getPlaybackLeaseService(provider).getManifestResponse(params.token, request.headers, session.userId);
        } catch (error) {
          return mapPlaybackError(error);
        }
      }, {
        params: t.Object({
          provider: t.UnionEnum(PROVIDER_NAMES),
          token: t.String({ minLength: 1 })
        })
      })

      .get("/:provider/leases/:token/metadata", async ({ params, request, services }) => {
        const rawToken = getSessionTokenFromRequest(request.headers);
        const session = rawToken ? await services.authService.me(rawToken) : null;
        if (!session) {
          return status(401, { detail: "Invalid or expired token" });
        }

        try {
          const provider = params.provider as ProviderName;
          return await services.providerRegistry.getPlaybackLeaseService(provider).getAudioMetadata(params.token, request.headers, session.userId);
        } catch (error) {
          return mapPlaybackError(error);
        }
      }, {
        params: t.Object({
          provider: t.UnionEnum(PROVIDER_NAMES),
          token: t.String({ minLength: 1 })
        })
      })
      .get("/:provider/leases/:token/content/:contentToken", async ({ params, request, services }) => {
        const rawToken = getSessionTokenFromRequest(request.headers);
        const session = rawToken ? await services.authService.me(rawToken) : null;
        if (!session) {
          return status(401, { detail: "Invalid or expired token" });
        }

        const normalizedContentToken = params.contentToken.split(".")[0] ?? params.contentToken;
        try {
          const provider = params.provider as ProviderName;
          return await services.providerRegistry.getPlaybackLeaseService(provider).getContentResponse(
            params.token,
            normalizedContentToken,
            request.headers,
            session.userId
          );
        } catch (error) {
          return mapPlaybackError(error);
        }
      }, {
        params: t.Object({
          provider: t.UnionEnum(PROVIDER_NAMES),
          token: t.String({ minLength: 1 }),
          contentToken: t.String({ minLength: 1 })
        })
      })
  );
