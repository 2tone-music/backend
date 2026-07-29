export type ProviderName = "tidal" | "soundcloud" | "youtube";
export const PROVIDER_NAMES = ["tidal", "soundcloud", "youtube"] as const;

export type ProviderItemRef = {
  provider: ProviderName;
  id: string;
};

export type PlaybackSource = {
  url: string;
  mimeType?: string;
  bitrate?: number;
};

export interface MusicProvider<TResult, TTrack> {
  readonly name: ProviderName;
  search(query: string): Promise<TResult[]>;
  getTrack(id: string): Promise<TTrack | null>;
  getPlaybackSource(id: string): Promise<PlaybackSource | null>;
}
