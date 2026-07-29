import type { ProviderPlaybackLeaseService } from "../modules/playback/core";
import type { DownloadProviderAdapter } from "../modules/downloads/provider-adapter";
import type { CatalogProviderClient } from "./contracts";
import { ProviderNotConfiguredError } from "./errors";
import type { ProviderName } from "./types";

export class ProviderRegistry {
  constructor(
    private readonly catalogClients: Partial<Record<ProviderName, CatalogProviderClient>>,
    private readonly playbackLeaseServices: Partial<Record<ProviderName, ProviderPlaybackLeaseService<unknown, unknown>>>,
    private readonly downloadAdapters: Partial<Record<ProviderName, DownloadProviderAdapter>>
  ) {}

  getCatalogClient(provider: ProviderName) {
    const client = this.catalogClients[provider];
    if (!client) {
      throw new ProviderNotConfiguredError(provider, "catalog");
    }

    return client;
  }

  getPlaybackLeaseService(provider: ProviderName) {
    const service = this.playbackLeaseServices[provider];
    if (!service) {
      throw new ProviderNotConfiguredError(provider, "playback");
    }

    return service;
  }

  getDownloadAdapter(provider: ProviderName) {
    const adapter = this.downloadAdapters[provider];
    if (!adapter) {
      throw new ProviderNotConfiguredError(provider, "download");
    }

    return adapter;
  }
}
