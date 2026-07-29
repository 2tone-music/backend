import { readBooleanEnv } from "./env";

export type SecurityConfig = {
  sessionCookieName: string;
  sessionCookieSecure: boolean;
  sessionCookieSameSite: "Strict" | "Lax" | "None";
  sessionCookieDomain?: string;
  internalBotSecret: string;
  downloadUrlSigningSecret: string;
};

const sameSiteRaw = (process.env.SESSION_COOKIE_SAME_SITE ?? "Lax").trim();
if (!["Strict", "Lax", "None"].includes(sameSiteRaw)) {
  throw new Error(`Invalid SESSION_COOKIE_SAME_SITE: ${sameSiteRaw}`);
}

export const securityConfig: SecurityConfig = {
  sessionCookieName: process.env.SESSION_COOKIE_NAME?.trim() || "two_tone_session",
  sessionCookieSecure: readBooleanEnv("SESSION_COOKIE_SECURE", true),
  sessionCookieSameSite: sameSiteRaw as SecurityConfig["sessionCookieSameSite"],
  sessionCookieDomain: process.env.SESSION_COOKIE_DOMAIN?.trim() || undefined,
  internalBotSecret: process.env.INTERNAL_BOT_SECRET ?? "",
  downloadUrlSigningSecret: process.env.DOWNLOAD_URL_SIGNING_SECRET ?? process.env.INTERNAL_BOT_SECRET ?? ""
};
