import type { ProviderName } from "./types";

export type ProviderCapability = "catalog" | "playback" | "download";

export class ProviderNotConfiguredError extends Error {
  constructor(
    public readonly provider: ProviderName,
    public readonly capability: ProviderCapability
  ) {
    super(`${capability[0]?.toUpperCase() ?? ""}${capability.slice(1)} provider not configured: ${provider}`);
    this.name = "ProviderNotConfiguredError";
  }
}

export class ProviderUnsupportedCatalogOperationError extends Error {
  constructor(
    public readonly provider: ProviderName,
    public readonly operation: string
  ) {
    super(`${provider} catalog operation is not implemented yet: ${operation}`);
    this.name = "ProviderUnsupportedCatalogOperationError";
  }
}
