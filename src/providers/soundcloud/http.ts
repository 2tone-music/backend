import type { SoundCloudConfig } from "../../config/soundcloud";
import { SoundCloudApiError, SoundCloudConfigError } from "./errors";

type QueryValue = string | number | boolean | undefined | null;

type RequestOptions = {
  authenticated?: boolean;
};

export class SoundCloudHttpClient {
  constructor(private readonly config: SoundCloudConfig) {}

  async get<TResponse>(
    pathOrUrl: string,
    query?: Record<string, QueryValue>,
    options?: RequestOptions
  ): Promise<TResponse> {
    const url = this.buildUrl(pathOrUrl, query);
    const headers: Record<string, string> = {
      "accept": "application/json"
    };

    if (options?.authenticated && this.config.oauthAccessToken) {
      headers.authorization = `OAuth ${this.config.oauthAccessToken}`;
    }

    const response = await fetch(url, { headers });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new SoundCloudApiError(
        response.status,
        `SoundCloud API error ${response.status}: ${body || response.statusText}`
      );
    }

    return response.json() as Promise<TResponse>;
  }

  buildUrl(pathOrUrl: string, query?: Record<string, QueryValue>) {
    if (!this.config.clientId) {
      throw new SoundCloudConfigError("SOUNDCLOUD_CLIENT_ID is required for SoundCloud provider support");
    }

    const url = pathOrUrl.startsWith("http://") || pathOrUrl.startsWith("https://")
      ? new URL(pathOrUrl)
      : new URL(pathOrUrl.replace(/^\//, ""), this.normalizeBaseUrl(this.config.apiBaseUrl));

    url.searchParams.set("client_id", this.config.clientId);
    url.searchParams.set("app_version", this.config.appVersion);
    url.searchParams.set("app_locale", this.config.appLocale);

    for (const [key, value] of Object.entries(query ?? {})) {
      if (value === undefined || value === null) {
        continue;
      }

      url.searchParams.set(key, String(value));
    }

    return url;
  }

  private normalizeBaseUrl(value: string) {
    return value.endsWith("/") ? value : `${value}/`;
  }
}
