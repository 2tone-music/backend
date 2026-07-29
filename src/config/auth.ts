import { readPositiveIntEnv } from "./env";

export type AuthConfig = {
  sessionTtlSeconds: number;
  totpIssuer: string;
};

export const authConfig: AuthConfig = {
  sessionTtlSeconds: readPositiveIntEnv("AUTH_SESSION_TTL", 2592000),
  totpIssuer: process.env.AUTH_TOTP_ISSUER?.trim() || "2tone",
};
