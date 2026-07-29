import Elysia, { status, t } from "elysia";
import type { AppSingleton } from "../../core/app-types";
import { MemoryRateLimiter } from "../../lib/rate-limit";
import { getSessionTokenFromRequest } from "../auth/routes";

const lastfmLimiter = new MemoryRateLimiter(20, 10 * 60 * 1000);

function getClientIp(headers: Headers) {
  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor) return forwardedFor.split(",")[0]?.trim() ?? "unknown";
  return headers.get("x-real-ip")?.trim() ?? "unknown";
}

async function currentSession({ request, services }: Pick<AppSingleton["decorator"], "services"> & { request: Request }) {
  const token = getSessionTokenFromRequest(request.headers);
  return token ? services.authService.me(token) : null;
}

export const lastfmRoutes = new Elysia<"/lastfm", AppSingleton>({ prefix: "/lastfm", normalize: "exactMirror" })
  .get("/link/start", async ({ query, services, request, set }) => {
    const session = await currentSession({ request, services });
    if (!session) {
      return status(401, { detail: "Invalid or expired token" });
    }

    const clientIp = getClientIp(request.headers);
    const rateLimit = lastfmLimiter.check(`lastfm:${clientIp}`);
    if (!rateLimit.allowed) {
      return status(429, { detail: "Too many link attempts", retryAfterSeconds: rateLimit.retryAfterSeconds });
    }

    try {
      const link = services.lastfmService.beginLink(session.userId, query.redirectPath);
      set.status = 302;
      set.headers.location = link.url;
      return;
    } catch (error) {
      return status(400, { detail: error instanceof Error ? error.message : "Failed to start Last.fm link" });
    }
  }, {
    query: t.Object({
      redirectPath: t.Optional(t.String({ minLength: 1 }))
    })
  })
  .get("/callback", async ({ query, services, set }) => {
    if (!query.token || !query.state) {
      return status(400, { detail: "Missing Last.fm token or state" });
    }

    try {
      const result = await services.lastfmService.completeLink({
        token: query.token,
        state: query.state
      });
      set.status = 302;
      set.headers.location = result.redirectPath ?? "/";
      return;
    } catch (error) {
      return status(400, { detail: error instanceof Error ? error.message : "Failed to link Last.fm account" });
    }
  }, {
    query: t.Object({
      token: t.Optional(t.String({ minLength: 1 })),
      state: t.Optional(t.String({ minLength: 1 }))
    })
  })
  .delete("/link", async ({ services, request }) => {
    const session = await currentSession({ request, services });
    if (!session) {
      return status(401, { detail: "Invalid or expired token" });
    }

    return services.lastfmService.unlink(session.userId);
  }, {
    response: {
      200: t.Object({ success: t.Boolean() }),
      401: t.Object({ detail: t.String() })
    }
  })
  .get("/status", async ({ services, request }) => {
    const session = await currentSession({ request, services });
    if (!session) {
      return status(401, { detail: "Invalid or expired token" });
    }

    return services.lastfmService.getStatus(session.userId);
  }, {
    response: {
      200: t.Object({
        linked: t.Boolean(),
        username: t.Optional(t.Nullable(t.String())),
        avatarUrl: t.Optional(t.Nullable(t.String())),
        linkedAt: t.Optional(t.String())
      }),
      401: t.Object({ detail: t.String() })
    }
  })
  .put("/settings", async ({ body, services, request }) => {
    const session = await currentSession({ request, services });
    if (!session) {
      return status(401, { detail: "Invalid or expired token" });
    }

    return services.lastfmService.setScrobbleEachRepeat(session.userId, body.scrobbleEachRepeat);
  }, {
    body: t.Object({
      scrobbleEachRepeat: t.Boolean()
    }),
    response: {
      200: t.Object({ scrobbleEachRepeat: t.Boolean() }),
      401: t.Object({ detail: t.String() })
    }
  })
  .post("/now-playing", async ({ body, services, request }) => {
    const session = await currentSession({ request, services });
    if (!session) {
      return status(401, { detail: "Invalid or expired token" });
    }

    return services.lastfmService.updateNowPlaying(session.userId, {
      artist: body.artist,
      track: body.track,
      album: body.album,
      durationSec: body.durationMs ? body.durationMs / 1000 : undefined
    });
  }, {
    body: t.Object({
      artist: t.String({ minLength: 1 }),
      track: t.String({ minLength: 1 }),
      album: t.Optional(t.String()),
      durationMs: t.Optional(t.Number({ minimum: 0 }))
    }),
    response: {
      200: t.Object({ ok: t.Boolean(), reason: t.Optional(t.String()) }),
      401: t.Object({ detail: t.String() })
    }
  })
  .post("/scrobble", async ({ body, services, request }) => {
    const session = await currentSession({ request, services });
    if (!session) {
      return status(401, { detail: "Invalid or expired token" });
    }

    return services.lastfmService.scrobble(session.userId, {
      artist: body.artist,
      track: body.track,
      album: body.album,
      durationSec: body.durationMs ? body.durationMs / 1000 : undefined,
      timestamp: body.timestamp ?? Math.floor(Date.now() / 1000)
    });
  }, {
    body: t.Object({
      artist: t.String({ minLength: 1 }),
      track: t.String({ minLength: 1 }),
      album: t.Optional(t.String()),
      durationMs: t.Optional(t.Number({ minimum: 0 })),
      timestamp: t.Optional(t.Number({ minimum: 0 }))
    }),
    response: {
      200: t.Object({ ok: t.Boolean(), reason: t.Optional(t.String()) }),
      401: t.Object({ detail: t.String() })
    }
  });
