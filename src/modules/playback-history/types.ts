import type { ProviderName } from "../../providers";
import type { ImageRef, TrackSummary } from "../../types/media";

export type PlaybackHistoryEntry = {
  id: string;
  playbackSessionId: string;
  provider: ProviderName;
  providerTrackId: string;
  track: TrackSummary;
  startedAt: string;
  completedAt: string | null;
  listenedMs: number;
  durationMs: number;
  countedAsPlay: boolean;
  source: string | null;
};

export type PlaybackProgressInput = {
  playbackSessionId: string;
  track: {
    ref: {
      provider: ProviderName;
      id: string;
    };
  };
  startedAt?: string;
  completed?: boolean;
  listenedMs?: number;
  positionMs?: number;
  durationMs: number;
  source?: string;
};

export type PlaybackHistoryStats = {
  provider: ProviderName;
  providerTrackId: string;
  totalPlays: number;
  totalListenedMs: number;
  lastPlayedAt: string | null;
};

export type PlaybackHistoryDateRange = {
  from?: Date;
  to?: Date;
};

export type PlaybackHistorySummary = {
  totalPlays: number;
  totalListenedMs: number;
  uniqueTracks: number;
  firstPlayedAt: string | null;
  lastPlayedAt: string | null;
  byProvider: PlaybackHistoryProviderAggregate[];
};

export type PlaybackHistoryProviderAggregate = {
  provider: ProviderName;
  totalPlays: number;
  totalListenedMs: number;
  uniqueTracks: number;
};

export type PlaybackHistoryTopTrack = {
  provider: ProviderName;
  providerTrackId: string;
  track: TrackSummary;
  totalPlays: number;
  totalListenedMs: number;
  lastPlayedAt: string | null;
};

export type PlaybackHistoryTopArtist = {
  provider: ProviderName;
  providerArtistId: string | null;
  name: string;
  image?: ImageRef;
  totalPlays: number;
  totalListenedMs: number;
  uniqueTracks: number;
  lastPlayedAt: string | null;
};
