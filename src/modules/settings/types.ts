import type { ProviderName } from "../../providers";

export type UserSettings = {
  preferredProviders: ProviderName[];
  explicitContentEnabled: boolean;
  audioQuality: "auto" | "high" | "lossless";
};

export const defaultUserSettings: UserSettings = {
  preferredProviders: ["tidal"],
  explicitContentEnabled: true,
  audioQuality: "auto"
};
