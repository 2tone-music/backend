import { status } from "elysia";
import { securityConfig } from "../../config";
import type { AuthService } from "./service";

export function requireBotSecret(headers: Headers) {
  const internalSecret = headers.get("x-internal-bot-secret");
  if (!internalSecret || internalSecret !== securityConfig.internalBotSecret || !securityConfig.internalBotSecret) {
    return { error: status(401, { detail: "Unauthorized" }) };
  }

  return { ok: true as const };
}

export function getBotDiscordUserId(headers: Headers) {
  const internalSecret = headers.get("x-internal-bot-secret");
  if (!internalSecret || internalSecret !== securityConfig.internalBotSecret || !securityConfig.internalBotSecret) {
    return { error: status(401, { detail: "Unauthorized" }) };
  }

  const discordId = headers.get("x-2tone-discord-user-id")?.trim();
  if (!discordId) {
    return { error: status(400, { detail: "Missing Discord user header" }) };
  }

  return { discordId };
}

export async function requireBotUser(authService: AuthService, headers: Headers) {
  const botAuth = getBotDiscordUserId(headers);
  if (botAuth.error) return botAuth;

  let user;
  try {
    user = await authService.getUserByDiscordId(botAuth.discordId!);
  } catch (error) {
    return { error: status(403, { detail: error instanceof Error ? error.message : "User is banned" }) };
  }
  if (!user) {
    return { error: status(404, { detail: "Discord account is not linked to a 2tone user" }) };
  }
  if (user.status !== "active") {
    return { error: status(403, { detail: "User is disabled" }) };
  }

  return {
    discordId: botAuth.discordId!,
    user
  };
}
