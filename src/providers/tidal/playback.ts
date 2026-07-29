import { runtimeConfig, tidalConfig } from "../../config";
import { logger } from "../../lib/logger";
import { fetchWithProxy } from "./proxy-fetch";
import type {
  TidalTrackManifestDocument,
  TidalTrackManifestFormat,
  TidalTrackManifestType,
  TidalTrackManifestUriScheme,
  TidalTrackManifestUsage
} from "./types";
import { TidalAuthService } from "./auth";

export type TidalTrackManifestRequest = {
  manifestType?: TidalTrackManifestType;
  formats?: TidalTrackManifestFormat[];
  uriScheme?: TidalTrackManifestUriScheme;
  usage?: TidalTrackManifestUsage;
  adaptive?: boolean;
  shareCode?: string;
};

export type TidalTrackManifestResult = {
  providerAccountId: number;
  providerAccountLabel: string;
  providerProxyUrl: string | null;
  manifest: TidalTrackManifestDocument;
};

export type ReservedPlaybackAccount = {
  accountId: number;
  accountLabel: string;
};

type AccountWaiter = {
  preferredAccountId?: number;
  resolve: (account: ReservedPlaybackAccount) => void;
  reject: (error: Error) => void;
  timeout: ReturnType<typeof setTimeout>;
};

export class TidalPlaybackService {
  private readonly activeSlots = new Map<number, number>();
  private readonly waiters: AccountWaiter[] = [];
  private readonly perAccountConcurrency = runtimeConfig.playbackAccountConcurrencyPerAccount;
  private readonly queueTimeoutMs = runtimeConfig.playbackAccountQueueTimeoutSeconds * 1000;

  constructor(
    private readonly accountAuth: TidalAuthService,
    private readonly baseUrl = tidalConfig.apiBaseUrl
  ) {}

  async getTrackManifest(
    trackId: string,
    request: TidalTrackManifestRequest = {}
  ): Promise<TidalTrackManifestResult> {
    const reserved = await this.reserveAccountSlot();

    try {
      return await this.getTrackManifestForAccount(trackId, request, reserved.accountId);
    } finally {
      this.releaseReservedAccount(reserved.accountId);
    }
  }

  getAccountQueueDepth() {
    return this.waiters.length;
  }

  async reserveAccountSlot(preferredAccountId?: number): Promise<ReservedPlaybackAccount> {
    return this.acquireAccountSlot(preferredAccountId);
  }

  releaseReservedAccount(accountId: number) {
    this.releaseAccountSlot(accountId);
  }

  async getTrackManifestForAccount(
    trackId: string,
    request: TidalTrackManifestRequest = {},
    accountId: number
  ): Promise<TidalTrackManifestResult> {
    const { access, manifest, refreshed } = await this.fetchTrackManifest(trackId, request, false, accountId);

    if (
      manifest.data.attributes?.trackPresentation === "PREVIEW"
      && manifest.data.attributes?.previewReason === "FULL_REQUIRES_SUBSCRIPTION"
      && !refreshed
    ) {
      const retry = await this.fetchTrackManifest(trackId, request, true, accountId);

        return {
          providerAccountId: retry.access.accountId,
          providerAccountLabel: retry.access.accountLabel,
          providerProxyUrl: retry.access.proxyUrl,
          manifest: retry.manifest
        };
      }

      return {
        providerAccountId: access.accountId,
        providerAccountLabel: access.accountLabel,
        providerProxyUrl: access.proxyUrl,
        manifest
      };
    }

  private async fetchTrackManifest(
    trackId: string,
    request: TidalTrackManifestRequest,
    forceRefresh: boolean,
    accountId: number
  ) {
    const url = this.buildTrackManifestUrl(trackId, request);
    let access = await this.accountAuth.getAccountAccessById(accountId, forceRefresh);
    let refreshed = forceRefresh;

    let response = await fetchWithProxy(url, {
      headers: {
        Authorization: `Bearer ${access.accessToken}`,
        Accept: "application/vnd.api+json"
      }
    }, access.proxyUrl);

    if (response.status === 401) {
      access = await this.accountAuth.getAccountAccessById(accountId, true);
      refreshed = true;
      response = await fetchWithProxy(url, {
        headers: {
          Authorization: `Bearer ${access.accessToken}`,
          Accept: "application/vnd.api+json"
        }
      }, access.proxyUrl);
    }

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to fetch TIDAL track manifest: ${response.status} ${response.statusText} - ${text}`);
    }

    return {
      access,
      refreshed,
      manifest: await response.json() as TidalTrackManifestDocument
    };
  }

  private buildTrackManifestUrl(trackId: string, request: TidalTrackManifestRequest) {
    const url = new URL(`trackManifests/${trackId}`, this.normalizeBaseUrl(this.baseUrl));

    url.searchParams.append("manifestType", request.manifestType ?? "HLS");

    for (const format of request.formats ?? ["AACLC"]) {
      url.searchParams.append("formats", format);
    }

    url.searchParams.append("uriScheme", request.uriScheme ?? "DATA");
    url.searchParams.append("usage", request.usage ?? "PLAYBACK");
    url.searchParams.append("adaptive", String(request.adaptive ?? true));

    if (request.shareCode) {
      url.searchParams.append("shareCode", request.shareCode);
    }

    return url;
  }

  private normalizeBaseUrl(baseUrl: string) {
    return baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  }

  private async acquireAccountSlot(preferredAccountId?: number): Promise<ReservedPlaybackAccount> {
    const account = await this.tryAcquireAccountSlot(preferredAccountId);
    if (account) {
      return account;
    }

    return new Promise<ReservedPlaybackAccount>((resolve, reject) => {
      const timeout = setTimeout(() => {
        const index = this.waiters.findIndex((waiter) => waiter.timeout === timeout);
        if (index >= 0) {
          this.waiters.splice(index, 1);
        }

        reject(new Error("Timed out waiting for an available playback account"));
      }, this.queueTimeoutMs);

      this.waiters.push({ preferredAccountId, resolve, reject, timeout });
      logger.debug("Playback account queued", {
        queueLength: this.waiters.length,
        preferredAccountId: preferredAccountId ?? null
      });
    });
  }

  private async tryAcquireAccountSlot(preferredAccountId?: number): Promise<ReservedPlaybackAccount | null> {
    const accounts = await this.accountAuth.listActiveAccounts();
    const candidateAccounts = preferredAccountId
      ? accounts.filter((account) => account.id === preferredAccountId)
      : accounts;

    for (const account of candidateAccounts) {
      const used = this.activeSlots.get(account.id) ?? 0;
      if (used >= this.perAccountConcurrency) {
        continue;
      }

      this.activeSlots.set(account.id, used + 1);
      logger.debug("Playback account acquired", {
        accountId: account.id,
        activeSlots: used + 1
      });
      return {
        accountId: account.id,
        accountLabel: account.accountLabel
      };
    }

    return null;
  }

  private releaseAccountSlot(accountId: number) {
    const used = this.activeSlots.get(accountId) ?? 0;
    if (used <= 1) {
      this.activeSlots.delete(accountId);
    } else {
      this.activeSlots.set(accountId, used - 1);
    }

    logger.debug("Playback account released", {
      accountId,
      activeSlots: this.activeSlots.get(accountId) ?? 0
    });

    void this.flushWaiters();
  }

  private async flushWaiters() {
    while (this.waiters.length > 0) {
      let resolved = false;

      for (let index = 0; index < this.waiters.length; index += 1) {
        const waiter = this.waiters[index];
        const account = await this.tryAcquireAccountSlot(waiter.preferredAccountId);
        if (!account) {
          continue;
        }

        this.waiters.splice(index, 1);
        clearTimeout(waiter.timeout);
        waiter.resolve(account);
        resolved = true;
        break;
      }

      if (!resolved) {
        return;
      }
    }
  }
}
