import Elysia, { status, t } from "elysia";
import { securityConfig } from "../../config";
import type { AppSingleton } from "../../core/app-types";
import { MemoryRateLimiter } from "../../lib/rate-limit";
import {
  AccountResponseSchema,
  AuthMeResponseSchema,
  AuthSessionResponseSchema,
  ErrorResponseSchema,
  PublicUserSchema,
  TotpConfirmResponseSchema,
  TotpDisableResponseSchema,
  TotpRecoveryCodesResponseSchema,
  TotpSetupResponseSchema,
  TotpStatusResponseSchema
} from "../../types/response-schemas";
import { requireBotSecret, requireBotUser } from "./bot-auth";
import { TotpError } from "./service";
import { TurnstileError } from "./turnstile";
import type { BanTargetType, UserRole } from "./repository";

const authLimiter = new MemoryRateLimiter(20, 10 * 60 * 1000);

function parseCookies(headers: Headers) {
  const raw = headers.get("cookie");
  if (!raw) return new Map<string, string>();
  const map = new Map<string, string>();
  for (const part of raw.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (!k) continue;
    map.set(k, decodeURIComponent(rest.join("=")));
  }
  return map;
}

export function getSessionTokenFromRequest(headers: Headers) {
  const auth = headers.get("authorization");
  if (auth?.startsWith("Bearer ")) {
    return auth.slice(7).trim();
  }

  const cookies = parseCookies(headers);
  return cookies.get(securityConfig.sessionCookieName) ?? null;
}

function buildSessionCookie(value: string, maxAge: number) {
  const attrs = [
    `${securityConfig.sessionCookieName}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    `SameSite=${securityConfig.sessionCookieSameSite}`,
    `Max-Age=${maxAge}`
  ];
  if (securityConfig.sessionCookieSecure) attrs.push("Secure");
  if (securityConfig.sessionCookieDomain) attrs.push(`Domain=${securityConfig.sessionCookieDomain}`);
  return attrs.join("; ");
}

function getClientIp(headers: Headers) {
  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor) return forwardedFor.split(",")[0]?.trim() ?? "unknown";
  return headers.get("x-real-ip")?.trim() ?? "unknown";
}

function authError(error: unknown) {
  if (error instanceof TotpError) {
    return status(401, {
      code: error.code,
      detail: error.message
    });
  }

  if (error instanceof TurnstileError) {
    return status(400, {
      code: error.code,
      detail: error.message
    });
  }

  return status(400, { detail: error instanceof Error ? error.message : "Authentication failed" });
}

async function currentSession({ request, services }: Pick<AppSingleton["decorator"], "services"> & { request: Request }) {
  const rawToken = getSessionTokenFromRequest(request.headers);
  return rawToken ? services.authService.me(rawToken) : null;
}

async function requireAdminSession({ request, services }: Pick<AppSingleton["decorator"], "services"> & { request: Request }) {
  const session = await currentSession({ request, services });
  if (!session) {
    return { error: status(401, { detail: "Invalid or expired token" }) };
  }

  if (session.status !== "active" || session.role !== "admin") {
    return { error: status(403, { detail: "Admin role is required" }) };
  }

  return { session };
}

async function requireBotAdmin({ request, services }: Pick<AppSingleton["decorator"], "services"> & { request: Request }) {
  const botAuth = await requireBotUser(services.authService, request.headers);
  if (botAuth.error) return botAuth;
  if (botAuth.user.role !== "admin") {
    return { error: status(403, { detail: "Admin role is required" }) };
  }

  return botAuth;
}

export const authRoutes = new Elysia<"/auth", AppSingleton>({ prefix: "/auth", normalize: "exactMirror" })
  .get("/turnstile", ({ services }) => {
    return {
      required: services.turnstileService.enabled,
      siteKey: services.turnstileService.siteKey,
      scriptUrl: "https://challenges.cloudflare.com/turnstile/v0/api.js"
    };
  }, {
    response: {
      200: t.Object({
        required: t.Boolean(),
        siteKey: t.Nullable(t.String()),
        scriptUrl: t.String()
      })
    }
  })
  .post("/register", async ({ body, services, request, set }) => {
    const clientIp = getClientIp(request.headers);
    const rateLimit = authLimiter.check(`register:${clientIp}`);
    if (!rateLimit.allowed) {
      return status(429, { detail: "Too many registration attempts", retryAfterSeconds: rateLimit.retryAfterSeconds });
    }

    try {
      await services.turnstileService.verifyPasswordAuth({
        token: body.turnstileToken,
        remoteIp: clientIp
      });
      const result = await services.authService.registerWithPassword({
        username: body.username,
        password: body.password,
        displayName: body.displayName,
        ip: clientIp,
        userAgent: request.headers.get("user-agent") ?? undefined
      });
      set.headers["set-cookie"] = buildSessionCookie(result.sessionToken, 60 * 60 * 24 * 30);
      return {
        user: result.user,
        session: {
          expiresAt: result.expiresAt
        }
      };
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      username: t.String({ minLength: 3, maxLength: 32 }),
      password: t.String({ minLength: 10 }),
      displayName: t.Optional(t.String({ minLength: 1, maxLength: 80 })),
      turnstileToken: t.Optional(t.String({ minLength: 1 }))
    }),
    response: {
      200: AuthSessionResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      429: ErrorResponseSchema
    }
  })
  .post("/login", async ({ body, services, request, set }) => {
    const clientIp = getClientIp(request.headers);
    const rateLimit = authLimiter.check(`login:${clientIp}`);
    if (!rateLimit.allowed) {
      return status(429, { detail: "Too many login attempts", retryAfterSeconds: rateLimit.retryAfterSeconds });
    }

    try {
      await services.turnstileService.verifyPasswordAuth({
        token: body.turnstileToken,
        remoteIp: clientIp
      });
      const result = await services.authService.loginWithPassword({
        username: body.username,
        password: body.password,
        totpCode: body.totpCode,
        ip: clientIp,
        userAgent: request.headers.get("user-agent") ?? undefined
      });
      set.headers["set-cookie"] = buildSessionCookie(result.sessionToken, 60 * 60 * 24 * 30);
      return {
        user: result.user,
        session: {
          expiresAt: result.expiresAt
        }
      };
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      username: t.String({ minLength: 1 }),
      password: t.String({ minLength: 1 }),
      totpCode: t.Optional(t.String({ minLength: 6, maxLength: 32 })),
      turnstileToken: t.Optional(t.String({ minLength: 1 }))
    }),
    response: {
      200: AuthSessionResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      429: ErrorResponseSchema
    }
  })
  .get("/discord/start", ({ query, services, request, set }) => {
    const clientIp = getClientIp(request.headers);
    const rateLimit = authLimiter.check(`discord:${clientIp}`);
    if (!rateLimit.allowed) {
      return status(429, { detail: "Too many OAuth attempts", retryAfterSeconds: rateLimit.retryAfterSeconds });
    }

    const auth = services.authService.beginDiscordAuth(query.redirectPath);
    set.status = 302;
    set.headers.location = auth.url;
    return;
  }, {
    query: t.Object({
      redirectPath: t.Optional(t.String({ minLength: 1 }))
    })
  })
  .post("/password/recovery/discord/start", ({ body, services, request, set }) => {
    const clientIp = getClientIp(request.headers);
    const rateLimit = authLimiter.check(`password-recovery:${clientIp}`);
    if (!rateLimit.allowed) {
      return status(429, { detail: "Too many password recovery attempts", retryAfterSeconds: rateLimit.retryAfterSeconds });
    }

    try {
      const auth = services.authService.beginDiscordPasswordRecovery({
        username: body.username,
        redirectPath: body.redirectPath
      });
      set.status = 202;
      return auth;
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      username: t.String({ minLength: 3, maxLength: 32 }),
      redirectPath: t.Optional(t.String({ minLength: 1 }))
    })
  })
  .get("/discord/callback", async ({ query, services, request, set }) => {
    if (query.error) {
      return status(400, {
        detail: "Discord OAuth error",
        error: query.error,
        errorDescription: query.error_description ?? null
      });
    }

    if (!query.code || !query.state) {
      return status(400, { detail: "Missing OAuth code/state" });
    }

    try {
      const result = await services.authService.completeDiscordAuth({
        code: query.code,
        state: query.state,
        ip: getClientIp(request.headers),
        userAgent: request.headers.get("user-agent") ?? undefined
      });

      set.headers["set-cookie"] = buildSessionCookie(result.sessionToken, 60 * 60 * 24 * 30);
      set.status = 302;
      set.headers.location = result.redirectPath ?? "/";
      return;
    } catch (error) {
      return authError(error);
    }
  }, {
    query: t.Object({
      code: t.Optional(t.String({ minLength: 1 })),
      state: t.Optional(t.String({ minLength: 1 })),
      error: t.Optional(t.String({ minLength: 1 })),
      error_description: t.Optional(t.String())
    })
  })
  .post("/logout", async ({ services, request, set }) => {
    const token = getSessionTokenFromRequest(request.headers);
    if (!token) {
      return status(401, { detail: "Missing token" });
    }

    await services.authService.logout(token);
    services.gatewayService.invalidateSession(token);
    set.headers["set-cookie"] = buildSessionCookie("", 0);
    return { success: true };
  }, {
    response: {
      200: t.Object({ success: t.Boolean() }),
      401: ErrorResponseSchema
    }
  })
  .post("/password", async ({ body, services, request }) => {
    const token = getSessionTokenFromRequest(request.headers);
    if (!token) {
      return status(401, { detail: "Missing token" });
    }

    try {
      return await services.authService.setPassword(token, {
        currentPassword: body.currentPassword,
        newPassword: body.newPassword
      });
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      currentPassword: t.Optional(t.String({ minLength: 1 })),
      newPassword: t.String({ minLength: 10 })
    }),
    response: {
      200: t.Object({ user: PublicUserSchema }),
      400: ErrorResponseSchema,
      401: ErrorResponseSchema
    }
  })
  .get("/account", async ({ services, request }) => {
    const token = getSessionTokenFromRequest(request.headers);
    if (!token) {
      return status(401, { detail: "Missing token" });
    }

    try {
      return await services.authService.getAccount(token);
    } catch (error) {
      return authError(error);
    }
  }, {
    response: {
      200: AccountResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema
    }
  })
  .patch("/account", async ({ body, services, request }) => {
    const token = getSessionTokenFromRequest(request.headers);
    if (!token) {
      return status(401, { detail: "Missing token" });
    }

    try {
      return await services.authService.updateAccount(token, {
        username: body.username,
        displayName: body.displayName,
        avatarUrl: body.avatarUrl
      });
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      username: t.Optional(t.String({ minLength: 3, maxLength: 32 })),
      displayName: t.Optional(t.String({ minLength: 1, maxLength: 80 })),
      avatarUrl: t.Optional(t.Nullable(t.String()))
    }),
    response: {
      200: AccountResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema
    }
  })
  .get("/me", async ({ services, request }) => {
    const token = getSessionTokenFromRequest(request.headers);
    if (!token) {
      return status(401, { detail: "Missing token" });
    }

    const session = await services.authService.me(token);
    if (!session) {
      return status(401, { detail: "Invalid token" });
    }

    return {
      user: {
        id: session.userId,
        username: session.username,
        displayName: session.displayName,
        avatarUrl: session.avatarUrl,
        role: session.role,
        status: session.status,
        playbackHistoryEnabled: session.playbackHistoryEnabled,
        scrobbleEachRepeat: session.scrobbleEachRepeat,
        tidalQuality: session.tidalQuality,
        soundcloudQuality: session.soundcloudQuality,
        youtubeQuality: session.youtubeQuality
      },
      session: {
        id: session.id,
        expiresAt: session.expiresAt
      }
    };
  }, {
    response: {
      200: AuthMeResponseSchema,
      401: ErrorResponseSchema
    }
  })
  .get("/totp", async ({ services, request }) => {
    const token = getSessionTokenFromRequest(request.headers);
    if (!token) {
      return status(401, { detail: "Missing token" });
    }

    try {
      return await services.authService.getTotpStatus(token);
    } catch (error) {
      return authError(error);
    }
  }, {
    response: {
      200: TotpStatusResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema
    }
  })
  .post("/totp/setup", async ({ services, request }) => {
    const clientIp = getClientIp(request.headers);
    const rateLimit = authLimiter.check(`totp:${clientIp}`);
    if (!rateLimit.allowed) {
      return status(429, { detail: "Too many attempts", retryAfterSeconds: rateLimit.retryAfterSeconds });
    }

    const token = getSessionTokenFromRequest(request.headers);
    if (!token) {
      return status(401, { detail: "Missing token" });
    }

    try {
      return await services.authService.beginTotpSetup(token);
    } catch (error) {
      return authError(error);
    }
  }, {
    response: {
      200: TotpSetupResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      429: ErrorResponseSchema
    }
  })
  .post("/totp/confirm", async ({ body, services, request }) => {
    const clientIp = getClientIp(request.headers);
    const rateLimit = authLimiter.check(`totp:${clientIp}`);
    if (!rateLimit.allowed) {
      return status(429, { detail: "Too many attempts", retryAfterSeconds: rateLimit.retryAfterSeconds });
    }

    const token = getSessionTokenFromRequest(request.headers);
    if (!token) {
      return status(401, { detail: "Missing token" });
    }

    try {
      return await services.authService.confirmTotpSetup(token, body.code);
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      code: t.String({ minLength: 6, maxLength: 10 })
    }),
    response: {
      200: TotpConfirmResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      429: ErrorResponseSchema
    }
  })
  .delete("/totp", async ({ body, services, request }) => {
    const clientIp = getClientIp(request.headers);
    const rateLimit = authLimiter.check(`totp:${clientIp}`);
    if (!rateLimit.allowed) {
      return status(429, { detail: "Too many attempts", retryAfterSeconds: rateLimit.retryAfterSeconds });
    }

    const token = getSessionTokenFromRequest(request.headers);
    if (!token) {
      return status(401, { detail: "Missing token" });
    }

    try {
      return await services.authService.disableTotp(token, {
        code: body.code,
        password: body.password
      });
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      code: t.String({ minLength: 6, maxLength: 32 }),
      password: t.Optional(t.String({ minLength: 1 }))
    }),
    response: {
      200: TotpDisableResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      429: ErrorResponseSchema
    }
  })
  .post("/totp/recovery-codes", async ({ body, services, request }) => {
    const clientIp = getClientIp(request.headers);
    const rateLimit = authLimiter.check(`totp:${clientIp}`);
    if (!rateLimit.allowed) {
      return status(429, { detail: "Too many attempts", retryAfterSeconds: rateLimit.retryAfterSeconds });
    }

    const token = getSessionTokenFromRequest(request.headers);
    if (!token) {
      return status(401, { detail: "Missing token" });
    }

    try {
      return await services.authService.regenerateTotpRecoveryCodes(token, body.code);
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      code: t.String({ minLength: 6, maxLength: 6 })
    }),
    response: {
      200: TotpRecoveryCodesResponseSchema,
      400: ErrorResponseSchema,
      401: ErrorResponseSchema,
      429: ErrorResponseSchema
    }
  })
  .post("/admin/users", async ({ body, services, request }) => {
    const admin = await requireAdminSession({ services, request });
    if (admin.error) return admin.error;

    try {
      return await services.authService.adminCreateDiscordLinkedUser(admin.session, {
        discordId: body.discordId,
        discordUsername: body.discordUsername,
        discordAvatarUrl: body.discordAvatarUrl,
        username: body.username,
        displayName: body.displayName,
        role: body.role as UserRole | undefined
      });
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      discordId: t.String({ minLength: 1 }),
      discordUsername: t.String({ minLength: 1 }),
      discordAvatarUrl: t.Optional(t.Nullable(t.String())),
      username: t.Optional(t.String({ minLength: 3, maxLength: 32 })),
      displayName: t.Optional(t.String({ minLength: 1, maxLength: 80 })),
      role: t.Optional(t.UnionEnum(["user", "supporter", "verified", "admin"]))
    })
  })
  .patch("/admin/users/:id/role", async ({ params, body, services, request }) => {
    const admin = await requireAdminSession({ services, request });
    if (admin.error) return admin.error;

    const userId = Number.parseInt(params.id, 10);
    if (!Number.isFinite(userId) || userId <= 0) {
      return status(400, { detail: "Invalid user id" });
    }

    try {
      return await services.authService.adminSetRole(admin.session, userId, body.role as UserRole);
    } catch (error) {
      return authError(error);
    }
  }, {
    params: t.Object({
      id: t.String({ minLength: 1 })
    }),
    body: t.Object({
      role: t.UnionEnum(["user", "supporter", "verified", "admin"])
    })
  })
  .post("/admin/users/:id/ban", async ({ params, body, services, request }) => {
    const admin = await requireAdminSession({ services, request });
    if (admin.error) return admin.error;

    const userId = Number.parseInt(params.id, 10);
    if (!Number.isFinite(userId) || userId <= 0) {
      return status(400, { detail: "Invalid user id" });
    }

    try {
      return await services.authService.adminBanUser(admin.session, userId, {
        reason: body.reason
      });
    } catch (error) {
      return authError(error);
    }
  }, {
    params: t.Object({
      id: t.String({ minLength: 1 })
    }),
    body: t.Object({
      reason: t.Optional(t.Nullable(t.String()))
    })
  })
  .post("/admin/bans", async ({ body, services, request }) => {
    const admin = await requireAdminSession({ services, request });
    if (admin.error) return admin.error;

    try {
      return await services.authService.adminBanTarget(admin.session, {
        type: body.type as BanTargetType,
        value: body.value,
        reason: body.reason
      });
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      type: t.UnionEnum(["discord_id", "username", "ip"]),
      value: t.String({ minLength: 1 }),
      reason: t.Optional(t.Nullable(t.String()))
    })
  })
  .delete("/admin/bans", async ({ body, services, request }) => {
    const admin = await requireAdminSession({ services, request });
    if (admin.error) return admin.error;

    try {
      return await services.authService.adminUnbanTarget(admin.session, {
        type: body.type as BanTargetType,
        value: body.value
      });
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      type: t.UnionEnum(["discord_id", "username", "ip"]),
      value: t.String({ minLength: 1 })
    })
  })
  .post("/bot/admin/users", async ({ body, services, request }) => {
    const admin = await requireBotAdmin({ services, request });
    if (admin.error) return admin.error;

    try {
      return await services.authService.adminCreateDiscordLinkedUser(admin.user, {
        discordId: body.discordId,
        discordUsername: body.discordUsername,
        discordAvatarUrl: body.discordAvatarUrl,
        username: body.username,
        displayName: body.displayName,
        role: body.role as UserRole | undefined
      });
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      discordId: t.String({ minLength: 1 }),
      discordUsername: t.String({ minLength: 1 }),
      discordAvatarUrl: t.Optional(t.Nullable(t.String())),
      username: t.Optional(t.String({ minLength: 3, maxLength: 32 })),
      displayName: t.Optional(t.String({ minLength: 1, maxLength: 80 })),
      role: t.Optional(t.UnionEnum(["user", "supporter", "verified", "admin"]))
    })
  })
  .post("/bot/admin/bans/discord", async ({ body, services, request }) => {
    const admin = await requireBotAdmin({ services, request });
    if (admin.error) return admin.error;

    try {
      return await services.authService.adminBanDiscordUser(admin.user, {
        discordId: body.discordId,
        username: body.username,
        ip: body.ip,
        reason: body.reason,
        actorDiscordId: admin.discordId
      });
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      discordId: t.Optional(t.Nullable(t.String({ minLength: 1 }))),
      username: t.Optional(t.Nullable(t.String({ minLength: 1 }))),
      ip: t.Optional(t.Nullable(t.String({ minLength: 1 }))),
      reason: t.Optional(t.Nullable(t.String()))
    })
  })
  .delete("/bot/admin/bans", async ({ body, services, request }) => {
    const admin = await requireBotAdmin({ services, request });
    if (admin.error) return admin.error;

    try {
      return await services.authService.adminUnbanTarget(admin.user, {
        type: body.type as BanTargetType,
        value: body.value,
        actorDiscordId: admin.discordId
      });
    } catch (error) {
      return authError(error);
    }
  }, {
    body: t.Object({
      type: t.UnionEnum(["discord_id", "username", "ip"]),
      value: t.String({ minLength: 1 })
    })
  })
  .patch("/bot/admin/users/by-discord/:discordId/role", async ({ params, body, services, request }) => {
    const admin = await requireBotAdmin({ services, request });
    if (admin.error) return admin.error;

    try {
      return await services.authService.adminSetRoleByDiscordId(admin.user, params.discordId, body.role as UserRole);
    } catch (error) {
      return authError(error);
    }
  }, {
    params: t.Object({
      discordId: t.String({ minLength: 1 })
    }),
    body: t.Object({
      role: t.UnionEnum(["user", "supporter", "verified", "admin"])
    })
  })
  .get("/bot/admin/users/by-discord/:discordId", async ({ params, services, request }) => {
    const admin = await requireBotAdmin({ services, request });
    if (admin.error) return admin.error;

    try {
      return await services.authService.adminGetUserByDiscordId(admin.user, params.discordId);
    } catch (error) {
      return authError(error);
    }
  }, {
    params: t.Object({
      discordId: t.String({ minLength: 1 })
    })
  })
  .get("/bot/users/by-discord/:discordId/link-status", async ({ params, services, request }) => {
    const secret = requireBotSecret(request.headers);
    if (secret.error) return secret.error;

    try {
      return await services.authService.getLinkStatusByDiscordId(params.discordId);
    } catch (error) {
      return authError(error);
    }
  }, {
    params: t.Object({
      discordId: t.String({ minLength: 1 })
    })
  })
  .get("/bot/me", async ({ services, request }) => {
    const botAuth = await requireBotUser(services.authService, request.headers);
    if (botAuth.error) return botAuth.error;

    return {
      user: {
        id: botAuth.user.id,
        username: botAuth.user.username,
        displayName: botAuth.user.displayName,
        role: botAuth.user.role,
        status: botAuth.user.status
      },
      discordId: botAuth.discordId
    };
  });
