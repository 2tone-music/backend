import { describe, expect, it } from "bun:test";
import { AuthorizationService } from "./authorization";

const authz = new AuthorizationService();

describe("authorization provider policies", () => {
  it("allows normal users to browse TIDAL catalog but not play TIDAL", () => {
    const user = { role: "user" as const, status: "active" as const };

    expect(authz.canUseCatalogProvider(user, "tidal").allowed).toBe(true);
    expect(authz.canUsePlaybackProvider(user, "tidal")).toEqual({
      allowed: false,
      code: "PLAYBACK_PROVIDER_REQUIRES_ROLE",
      detail: "tidal playback requires supporter, verified, or admin role"
    });
  });

  it("allows verified users to play and download TIDAL", () => {
    const user = { role: "verified" as const, status: "active" as const };

    expect(authz.canUsePlaybackProvider(user, "tidal").allowed).toBe(true);
    expect(authz.canUseDownloadProvider(user, "tidal").allowed).toBe(true);
  });

  it("keeps public providers open to normal users", () => {
    const user = { role: "user" as const, status: "active" as const };

    expect(authz.canUseCatalogProvider(user, "soundcloud").allowed).toBe(true);
    expect(authz.canUsePlaybackProvider(user, "soundcloud").allowed).toBe(true);
    expect(authz.canUseDownloadProvider(user, "soundcloud").allowed).toBe(true);
  });
});
