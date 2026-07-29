export type TurnstileConfig = {
  siteKey: string;
  secretKey: string;
  verifyUrl: string;
};

export const turnstileConfig: TurnstileConfig = {
  siteKey: process.env.TURNSTILE_SITE_KEY ?? "",
  secretKey: process.env.TURNSTILE_SECRET_KEY ?? "",
  verifyUrl: process.env.TURNSTILE_VERIFY_URL ?? "https://challenges.cloudflare.com/turnstile/v0/siteverify"
};
