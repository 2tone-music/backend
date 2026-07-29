import { tidalConfig } from "../../config";
import { logger } from "../../lib/logger";
import { TidalBrowseAuthService } from "./browse-auth";
import { TidalAuthService } from "./auth";
import { fetchWithProxy } from "./proxy-fetch";
import {
  TidalAccountFlaggedError,
  TidalApiError,
  TidalAuthError,
  TidalRateLimitError
} from "./errors"

export type TidalAuthMode = "browse" | "account";
type TidalQueryValue = string | number | boolean | Array<string | number | boolean> | undefined;

type CacheEntry = {
  expiresAt: number;
  value: unknown;
};

export class TidalHttpClient {
  private readonly responseCache = new Map<string, CacheEntry>();

  constructor(
    private readonly accountAuth: TidalAuthService,
    private readonly browseAuth: TidalBrowseAuthService,
    private readonly baseUrl = tidalConfig.apiBaseUrl
  ) {}

  async get<T>(
    path: string,
    query?: Record<string, TidalQueryValue>,
    options?: { auth?: TidalAuthMode }
  ) {
    return this.request<T>("GET", path, { query, auth: options?.auth });
  }

  async post<T>(path: string, body?: unknown, options?: { auth?: TidalAuthMode }) {
    return this.request<T>("POST", path, { body, auth: options?.auth });
  }

  private async request<T>(
    method: string,
    path: string,
    options: {
      query?: Record<string, TidalQueryValue>;
      body?: unknown;
      auth?: TidalAuthMode;
    } = {}
  ): Promise<T> {
    const authMode = options.auth ?? "browse";
    const url = this.buildUrl(path, options.query);
    const cacheKey = this.buildCacheKey(method, url, authMode);
    const bypassCache = this.shouldBypassCache(url);

    if (this.isCacheable(method, authMode) && !bypassCache) {
      const cached = this.getCached<T>(cacheKey);
      if (cached) {
        logger.debug("Tidal HTTP cache hit", {
          method,
          authMode,
          url: url.toString()
        });
        return cached;
      }
    }

    logger.debug("Tidal HTTP request start", {
      method,
      authMode,
      url: url.toString(),
      hasBody: options.body !== undefined
    });

    const initialAuth = await this.getAuthContext(authMode);

    let response = await fetchWithProxy(url, {
      method,
      headers: {
        Authorization: `Bearer ${initialAuth.accessToken}`,
        Accept: "application/vnd.api+json",
        ...(options.body ? { "Content-Type": "application/json" } : {})
      },
      body: options.body ? JSON.stringify(options.body) : undefined
    }, initialAuth.proxyUrl);

    if (response.status === 401) {
      logger.warn("Tidal HTTP received 401, forcing token refresh", {
        method,
        authMode,
        url: url.toString()
      });

      if (this.isCacheable(method, authMode) && !bypassCache) {
        this.responseCache.delete(cacheKey);
      }

      const refreshedAuth = await this.getAuthContext(authMode, true);
      response = await fetchWithProxy(url, {
        method,
        headers: {
          Authorization: `Bearer ${refreshedAuth.accessToken}`,
          Accept: "application/vnd.api+json",
          ...(options.body ? { "Content-Type": "application/json" } : {})
        },
        body: options.body ? JSON.stringify(options.body) : undefined
      }, refreshedAuth.proxyUrl);
    }

    if (!response.ok) {
      logger.warn("Tidal HTTP request failed", {
        method,
        authMode,
        url: url.toString(),
        status: response.status,
        statusText: response.statusText
      });
      await this.throwForResponse(response);
    }

    const data = (await response.json()) as T;

    logger.debug("Tidal HTTP request success", {
      method,
      authMode,
      url: url.toString(),
      status: response.status,
      cacheControl: response.headers.get("cache-control")
    });

    if (this.isCacheable(method, authMode) && !bypassCache) {
      this.setCached(cacheKey, data, response.headers.get("cache-control"));
    } else if (this.isCacheable(method, authMode) && bypassCache) {
      logger.debug("Tidal HTTP cache bypassed", {
        method,
        authMode,
        url: url.toString()
      });
    }

    return data;
  }

  private buildUrl(path: string, query?: Record<string, TidalQueryValue>) {
    const url = new URL(path, this.baseUrl);

    for (const [key, value] of Object.entries(query ?? {})) {
      if (value !== undefined) {
        if (Array.isArray(value)) {
          for (const item of value) {
            url.searchParams.append(key, String(item));
          }
          continue;
        }

        url.searchParams.append(key, String(value));
      }
    }

    return url;
  }

  private buildCacheKey(method: string, url: URL, authMode: TidalAuthMode) {
    return `${method}:${authMode}:${url.toString()}`;
  }

  private isCacheable(method: string, authMode: TidalAuthMode) {
    return method === "GET" && authMode === "browse";
  }

  private shouldBypassCache(url: URL) {
    const path = url.pathname.toLowerCase();
    return path.includes("/searchresults/") || path.includes("/searchsuggestions/");
  }

  private getCached<T>(cacheKey: string): T | null {
    const cached = this.responseCache.get(cacheKey);
    if (!cached) {
      return null;
    }

    if (Date.now() >= cached.expiresAt) {
      this.responseCache.delete(cacheKey);
      return null;
    }

    return cached.value as T;
  }

  private setCached(cacheKey: string, value: unknown, cacheControlHeader: string | null) {
    const maxAgeSeconds = this.parseMaxAge(cacheControlHeader);
    if (maxAgeSeconds === null || maxAgeSeconds <= 0) {
      logger.debug("Tidal HTTP cache skipped", {
        cacheKey,
        cacheControl: cacheControlHeader
      });
      return;
    }

    this.responseCache.set(cacheKey, {
      value,
      expiresAt: Date.now() + maxAgeSeconds * 1000
    });

    logger.debug("Tidal HTTP cache stored", {
      cacheKey,
      maxAgeSeconds
    });
  }

  private parseMaxAge(cacheControlHeader: string | null) {
    if (!cacheControlHeader) {
      return null;
    }

    const parts = cacheControlHeader
      .split(",")
      .map((part) => part.trim().toLowerCase());

    for (const part of parts) {
      if (!part.startsWith("max-age=")) {
        continue;
      }

      const value = Number.parseInt(part.slice("max-age=".length), 10);
      if (Number.isFinite(value)) {
        return value;
      }
    }

    return null;
  }

  private async getAuthContext(authMode: TidalAuthMode, forceRefresh = false) {
    if (authMode === "account") {
      return this.accountAuth.getAccountAccess(forceRefresh);
    }

    return {
      accessToken: await this.browseAuth.getAccessToken(forceRefresh),
      proxyUrl: null
    };
  }

  private async throwForResponse(response: Response): Promise<never> {
    const text = await response.text();

    if (response.status === 401) {
      throw new TidalAuthError(`Unauthorized: ${text}`);
    }

    if (response.status === 403) {
      throw new TidalAccountFlaggedError(`Forbidden: ${text}`);
    }

    if (response.status === 429) {
      throw new TidalRateLimitError(`Rate limit exceeded: ${text}`);
    }

    throw new TidalApiError(`API error ${response.status}: ${text}`);
  }
}
