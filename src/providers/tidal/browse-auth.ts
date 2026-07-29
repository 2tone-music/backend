import { tidalConfig } from "../../config";

type BrowseTokenResponse = {
  access_token: string;
  expires_in: number;
  scope?: string;
  token_type?: string;
};

export class TidalBrowseAuthService {
  private accessToken: string | null = null;
  private expiresAt = 0;
  private refreshPromise: Promise<string> | null = null;

  async getAccessToken(forceRefresh = false): Promise<string> {
    if (!forceRefresh && this.accessToken && Date.now() < this.expiresAt - 30_000) {
      return this.accessToken;
    }

    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = this.fetchAccessToken().finally(() => {
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

  private async fetchAccessToken(): Promise<string> {
    const response = await fetch(`${tidalConfig.authBaseUrl}/v1/oauth2/token`, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${tidalConfig.browseClientId}:${tidalConfig.browseClientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        scope: tidalConfig.browseScope
      })
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to get Tidal browse token: ${response.status} ${response.statusText} - ${text}`);
    }

    const data = await response.json() as BrowseTokenResponse;

    this.accessToken = data.access_token;
    this.expiresAt = Date.now() + data.expires_in * 1000;

    return this.accessToken;
  }
}
