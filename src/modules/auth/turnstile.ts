import type { TurnstileConfig } from "../../config/turnstile";

type TurnstileResponse = {
  success: boolean;
  "error-codes"?: string[];
};

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export class TurnstileError extends Error {
  constructor(message: string, readonly code = "TURNSTILE_FAILED") {
    super(message);
    this.name = "TurnstileError";
  }
}

export class TurnstileService {
  constructor(
    private readonly config: TurnstileConfig,
    private readonly fetcher: Fetcher = fetch
  ) {}

  get enabled() {
    return this.config.secretKey.trim().length > 0;
  }

  get siteKey() {
    return this.config.siteKey.trim() || null;
  }

  async verifyPasswordAuth(input: { token?: string; remoteIp?: string }) {
    if (!this.enabled) {
      return {
        required: false,
        verified: true
      };
    }

    const token = input.token?.trim();
    if (!token) {
      throw new TurnstileError("Turnstile token is required", "TURNSTILE_TOKEN_REQUIRED");
    }

    const body = new URLSearchParams({
      secret: this.config.secretKey,
      response: token
    });
    if (input.remoteIp && input.remoteIp !== "unknown") {
      body.set("remoteip", input.remoteIp);
    }

    const response = await this.fetcher(this.config.verifyUrl, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded"
      },
      body
    });

    if (!response.ok) {
      throw new TurnstileError(`Turnstile verification failed with HTTP ${response.status}`);
    }

    const payload = await response.json() as TurnstileResponse;
    if (!payload.success) {
      throw new TurnstileError("Turnstile verification failed", "TURNSTILE_INVALID");
    }

    return {
      required: true,
      verified: true
    };
  }
}
