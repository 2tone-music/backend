import type { PlaybackCacheStats } from "./cache";
import type { ProviderName } from "../../../providers/types";

export type ProviderPlaybackStats = {
  provider: string;
  leases: number;
  manifestCacheEntries: number;
  warmingManifests: number;
  reservedPlaybackAccounts: number;
  accountQueueDepth: number | null;
};

export type PlaybackAudioMetadata = {
  state: "idle" | "probing" | "ready" | "unavailable";
  codec?: string;
  format?: string;
  quality?: string;
  bitRateKbps?: number;
  sampleRateHz?: number;
  bitsPerSample?: number;
  channels?: number;
  source?: "flac-streaminfo" | "adts" | "mp4-sample-entry" | "yt-dlp" | "soundcloud-transcoding";
  probedAt?: string;
  message?: string;
};

export type PlaybackAudioMetadataUpdate = {
  userId: number;
  provider: ProviderName;
  leaseToken: string;
  trackId: string;
  metadata: PlaybackAudioMetadata;
};

export type PlaybackAudioMetadataNotifier = (update: PlaybackAudioMetadataUpdate) => void;

export interface ProviderPlaybackLeaseService<TCreateInput, TLeaseView> {
  createTrackLease(input: TCreateInput): Promise<TLeaseView>;
  getManifestResponse(leaseToken: string, headers: Headers, requesterUserId: number): Promise<Response>;
  getContentResponse(
    leaseToken: string,
    contentToken: string,
    headers: Headers,
    requesterUserId: number
  ): Promise<Response>;
  getAudioMetadata(leaseToken: string, headers: Headers, requesterUserId: number): Promise<PlaybackAudioMetadata>;
  getCacheStats(): Promise<PlaybackCacheStats>;
  getPlaybackStats(): ProviderPlaybackStats;
}
