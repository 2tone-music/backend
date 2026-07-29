import type { ProviderName } from "../providers";
import type { UserRole, UserStatus } from "./auth/repository";

type Principal = {
  role: UserRole;
  status: UserStatus;
};

export type AuthorizationDecision =
  | { allowed: true }
  | { allowed: false; code: string; detail: string };

export class AuthorizationDeniedError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status = 403
  ) {
    super(message);
  }
}

export function assertAuthorized(decision: AuthorizationDecision) {
  if (!decision.allowed) {
    throw new AuthorizationDeniedError(decision.code, decision.detail);
  }
}

type AccessLevel = "public" | "elevated";

type ProviderAccessPolicy = {
  catalog: AccessLevel;
  playback: AccessLevel;
  download: AccessLevel;
};

const ELEVATED_ROLES = new Set<UserRole>(["supporter", "verified", "admin"]);

const PROVIDER_ACCESS_POLICIES = {
  tidal: {
    catalog: "public",
    playback: "elevated",
    download: "elevated"
  },
  soundcloud: {
    catalog: "public",
    playback: "public",
    download: "public"
  },
  youtube: {
    catalog: "public",
    playback: "public",
    download: "public"
  }
} satisfies Record<ProviderName, ProviderAccessPolicy>;

function canUseAccessLevel(principal: Principal, level: AccessLevel): AuthorizationDecision {
  if (principal.status !== "active") {
    return {
      allowed: false,
      code: "ACCOUNT_DISABLED",
      detail: "Account is disabled"
    };
  }

  if (level === "public" || principal.role === "admin" || ELEVATED_ROLES.has(principal.role)) {
    return { allowed: true };
  }

  return {
    allowed: false,
    code: "ROLE_REQUIRED",
    detail: "This provider requires supporter, verified, or admin role"
  };
}

export class AuthorizationService {
  providerPolicy(provider: ProviderName) {
    return PROVIDER_ACCESS_POLICIES[provider];
  }

  canUseCatalogProvider(principal: Principal, provider: ProviderName): AuthorizationDecision {
    return canUseAccessLevel(principal, PROVIDER_ACCESS_POLICIES[provider].catalog);
  }

  canUsePlaybackProvider(principal: Principal, provider: ProviderName): AuthorizationDecision {
    const decision = canUseAccessLevel(principal, PROVIDER_ACCESS_POLICIES[provider].playback);
    if (!decision.allowed && decision.code === "ROLE_REQUIRED") {
      return {
        allowed: false,
        code: "PLAYBACK_PROVIDER_REQUIRES_ROLE",
        detail: `${provider} playback requires supporter, verified, or admin role`
      };
    }
    return decision;
  }

  canUseDownloadProvider(principal: Principal, provider: ProviderName): AuthorizationDecision {
    const decision = canUseAccessLevel(principal, PROVIDER_ACCESS_POLICIES[provider].download);
    if (!decision.allowed && decision.code === "ROLE_REQUIRED") {
      return {
        allowed: false,
        code: "DOWNLOAD_PROVIDER_REQUIRES_ROLE",
        detail: `${provider} downloads require supporter, verified, or admin role`
      };
    }
    return decision;
  }

  canDownloadSoundCloudOriginal(principal: Principal): boolean {
    return principal.status === "active" && (principal.role === "verified" || principal.role === "admin");
  }

  providerAccessFor(principal: Principal, provider: ProviderName) {
    return {
      provider,
      policy: this.providerPolicy(provider),
      catalog: this.canUseCatalogProvider(principal, provider),
      playback: this.canUsePlaybackProvider(principal, provider),
      download: this.canUseDownloadProvider(principal, provider)
    };
  }
}
