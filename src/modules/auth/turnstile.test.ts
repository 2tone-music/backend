import { describe, expect, it } from "bun:test";
import { TurnstileError, TurnstileService } from "./turnstile";

describe("TurnstileService", () => {
  it("bypasses verification when no secret is configured", async () => {
    const service = new TurnstileService({
      siteKey: "",
      secretKey: "",
      verifyUrl: "https://example.com/turnstile"
    });

    await expect(service.verifyPasswordAuth({})).resolves.toEqual({
      required: false,
      verified: true
    });
  });

  it("exposes the public site key without requiring a secret", () => {
    const service = new TurnstileService({
      siteKey: "site",
      secretKey: "",
      verifyUrl: "https://example.com/turnstile"
    });

    expect(service.siteKey).toBe("site");
    expect(service.enabled).toBe(false);
  });

  it("requires a token when configured", async () => {
    const service = new TurnstileService({
      siteKey: "site",
      secretKey: "secret",
      verifyUrl: "https://example.com/turnstile"
    });

    await expect(service.verifyPasswordAuth({})).rejects.toThrow(TurnstileError);
  });

  it("posts token verification to Turnstile", async () => {
    const requests: RequestInit[] = [];
    const service = new TurnstileService({
      siteKey: "site",
      secretKey: "secret",
      verifyUrl: "https://example.com/turnstile"
    }, async (_url, init) => {
      requests.push(init ?? {});
      return Response.json({ success: true });
    });

    await expect(service.verifyPasswordAuth({
      token: "token",
      remoteIp: "203.0.113.10"
    })).resolves.toEqual({
      required: true,
      verified: true
    });

    const body = requests[0]?.body as URLSearchParams;
    expect(body.get("secret")).toBe("secret");
    expect(body.get("response")).toBe("token");
    expect(body.get("remoteip")).toBe("203.0.113.10");
  });

  it("rejects failed Turnstile responses", async () => {
    const service = new TurnstileService({
      siteKey: "site",
      secretKey: "secret",
      verifyUrl: "https://example.com/turnstile"
    }, async () => Response.json({ success: false, "error-codes": ["invalid-input-response"] }));

    await expect(service.verifyPasswordAuth({ token: "bad" })).rejects.toThrow(TurnstileError);
  });
});
