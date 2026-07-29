import { ProviderRepository } from "../../modules/providers/repository";
import { tidalConfig } from "../../config";
import { fetchWithProxy } from "./proxy-fetch";

export type TidalAccountAccess = {
  accountId: number;
  accountLabel: string;
  accessToken: string;
  proxyUrl: string | null;
};

export class TidalAuthService {
  constructor(private readonly providerRepository: ProviderRepository) {}

  async listActiveAccounts() {
    return this.providerRepository.listActiveAccounts("tidal");
  }

  async getAccessToken(forceRefresh = false) {
    const access = await this.getAccountAccess(forceRefresh);
    return access.accessToken;
  }

  async getAccountAccess(forceRefresh = false): Promise<TidalAccountAccess> {
    const account = await this.providerRepository.getDefaultAccount("tidal");
    if (!account) {
      throw new Error("No default Tidal account configured");
    }

    return this.getAccountAccessById(account.id, forceRefresh);
  }

  async getAccountAccessById(accountId: number, forceRefresh = false): Promise<TidalAccountAccess> {
    const account = await this.providerRepository.getAccountById(accountId);

    if (!account) {
      throw new Error("Tidal account not found");
    }

    if (account.provider !== "tidal") {
      throw new Error("Account is not a TIDAL account");
    }

    if (account.status !== "active") {
      throw new Error("Tidal account is not active");
    }

    const token = await this.providerRepository.getTokenByAccountId(account.id);

    if (!token) {
      throw new Error("No token found for default Tidal account");
    }

    if (!forceRefresh && !this.isExpired(token.expiresAt)) {
      return {
        accountId: account.id,
        accountLabel: account.accountLabel,
        accessToken: token.accessToken,
        proxyUrl: account.proxyUrl
      };
    }

    if (!token.refreshToken) {
      throw new Error("No refresh token available for default Tidal account");
    }

    const refreshed = await this.refreshToken({
      clientId: token.clientId,
      clientSecret: token.clientSecret,
      refreshToken: token.refreshToken,
      scope: token.scope
    }, account.proxyUrl);

    await this.providerRepository.upsertToken({
      providerAccountId: account.id,
      clientId: token.clientId,
      clientSecret: token.clientSecret,
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? token.refreshToken,
      tokenType: refreshed.tokenType,
      scope: refreshed.scope,
      expiresAt: refreshed.expiresAt
    });

    return {
      accountId: account.id,
      accountLabel: account.accountLabel,
      accessToken: refreshed.accessToken,
      proxyUrl: account.proxyUrl
    };
  }

  private isExpired(expiresAt: string | null) {
    if (!expiresAt) return false;
    return new Date(expiresAt).getTime() <= Date.now() + 30_000;
  }

  private async refreshToken(token: {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
    scope: string | null;
  }, proxyUrl: string | null): Promise<{
    accessToken: string;
    refreshToken?: string;
    tokenType?: string;
    scope?: string;
    expiresAt: string;
  }> {
    const resolvedScope = token.scope?.trim() || tidalConfig.refreshScope;
    const response = await fetchWithProxy("https://auth.tidal.com/v1/oauth2/token", {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${token.clientId}:${token.clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: token.refreshToken,
        client_id: token.clientId,
        scope: resolvedScope
      })
    }, proxyUrl);

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to refresh Tidal token: ${response.status} ${response.statusText} - ${text}`);
    }

    const data = await response.json() as {
      access_token: string;
      refresh_token?: string;
      token_type?: string;
      scope?: string;
      expires_in: number;
    };

    return {
      accessToken: data.access_token,
      refreshToken: data.refresh_token,
      tokenType: data.token_type,
      scope: data.scope,
      expiresAt: new Date(Date.now() + data.expires_in * 1000).toISOString()
    };
  }
}
