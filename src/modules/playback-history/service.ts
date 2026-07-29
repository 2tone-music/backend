import { PROVIDER_NAMES, type CatalogProviderClient, type ProviderName, type ProviderRegistry } from "../../providers";
import type { ImageRef, TrackSummary } from "../../types/media";
import type { SessionView } from "../auth/repository";
import { PlaybackHistoryRepository, type PlaybackHistoryWrite } from "./repository";
import type { PlaybackHistoryDateRange, PlaybackProgressInput } from "./types";

export class PlaybackHistoryValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PlaybackHistoryValidationError";
  }
}

type PendingPlayback = {
  userId: number;
  playbackSessionId: string;
  provider: ProviderName;
  providerTrackId: string;
  startedAt: Date;
  completedAt: Date | null;
  listenedMs: number;
  durationMs: number;
  countedAsPlay: boolean;
  source?: string | null;
};

export class PlaybackHistoryService {
  private readonly pending = new Map<string, PendingPlayback>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private flushing: Promise<void> | null = null;

  constructor(
    private readonly repository: PlaybackHistoryRepository,
    private readonly providerRegistry: ProviderRegistry,
    private readonly flushDelayMs = 5000,
    private readonly flushBatchSize = 100
  ) {}

  async setHistoryEnabled(userId: number, enabled: boolean) {
    if (!enabled) {
      this.clearPendingForUser(userId);
    }

    return {
      playbackHistoryEnabled: await this.repository.setHistoryEnabled(userId, enabled)
    };
  }

  async recordProgress(session: SessionView, input: PlaybackProgressInput) {
    const event = this.normalize(session.userId, input);
    const countedAsPlay = event.listenedMs / event.durationMs >= 0.5;

    if (!session.playbackHistoryEnabled) {
      return {
        accepted: true,
        tracked: false,
        countedAsPlay,
        reason: "playback_history_disabled" as const
      };
    }

    const key = this.pendingKey(event.userId, event.playbackSessionId);
    const existing = this.pending.get(key);
    this.pending.set(key, existing ? {
      ...existing,
      completedAt: event.completedAt ?? existing.completedAt,
      listenedMs: Math.max(existing.listenedMs, event.listenedMs),
      durationMs: event.durationMs,
      countedAsPlay: existing.countedAsPlay || countedAsPlay,
      source: event.source ?? existing.source
    } : {
      ...event,
      countedAsPlay
    });

    if (input.completed || this.pending.size >= this.flushBatchSize) {
      await this.flush();
    } else {
      this.scheduleFlush();
    }

    return {
      accepted: true,
      tracked: true,
      countedAsPlay
    };
  }

  recent(userId: number, limit = 50) {
    return this.repository.recent(userId, Math.min(Math.max(limit, 1), 100));
  }

  trackStats(userId: number, provider: ProviderName, providerTrackId: string) {
    return this.repository.trackStats(userId, provider, providerTrackId);
  }

  summary(userId: number, input: { from?: string; to?: string } = {}) {
    return this.repository.summary(userId, this.normalizeDateRange(input));
  }

  topTracks(userId: number, input: { from?: string; to?: string; limit?: number } = {}) {
    return this.repository.topTracks(
      userId,
      this.normalizeLimit(input.limit, 50),
      this.normalizeDateRange(input)
    );
  }

  topArtists(userId: number, input: { from?: string; to?: string; limit?: number } = {}) {
    return this.repository.topArtists(
      userId,
      this.normalizeLimit(input.limit, 50),
      this.normalizeDateRange(input)
    );
  }

  async flush() {
    if (this.flushing) {
      await this.flushing;
      return;
    }

    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }

    const pending = [...this.pending.values()];
    this.pending.clear();
    if (pending.length === 0) return;

    this.flushing = this.resolveAndFlush(pending).finally(() => {
      this.flushing = null;
    });
    await this.flushing;
  }

  private normalize(userId: number, input: PlaybackProgressInput): PendingPlayback {
    const playbackSessionId = input.playbackSessionId?.trim();
    if (!playbackSessionId || playbackSessionId.length > 80 || !/^[a-zA-Z0-9_.:-]+$/.test(playbackSessionId)) {
      throw new PlaybackHistoryValidationError("playbackSessionId must be 1-80 URL-safe characters");
    }

    const provider = input.track?.ref?.provider;
    const providerTrackId = input.track?.ref?.id?.trim();
    if (!provider || !PROVIDER_NAMES.includes(provider)) {
      throw new PlaybackHistoryValidationError(`track.ref.provider must be one of: ${PROVIDER_NAMES.join(", ")}`);
    }

    if (!providerTrackId) {
      throw new PlaybackHistoryValidationError("track.ref.id is required");
    }

    if (!Number.isFinite(input.durationMs) || input.durationMs <= 0) {
      throw new PlaybackHistoryValidationError("durationMs must be greater than zero");
    }

    const listenedMs = Math.max(input.listenedMs ?? 0, input.positionMs ?? 0);
    if (!Number.isFinite(listenedMs) || listenedMs < 0) {
      throw new PlaybackHistoryValidationError("listenedMs or positionMs must be a non-negative number");
    }

    const startedAt = input.startedAt ? new Date(input.startedAt) : new Date();
    if (Number.isNaN(startedAt.getTime())) {
      throw new PlaybackHistoryValidationError("startedAt must be a valid date");
    }

    return {
      userId,
      playbackSessionId,
      provider,
      providerTrackId,
      startedAt,
      completedAt: input.completed ? new Date() : null,
      listenedMs: Math.min(Math.round(listenedMs), Math.round(input.durationMs)),
      durationMs: Math.round(input.durationMs),
      countedAsPlay: false,
      source: input.source?.trim().slice(0, 80) || null
    };
  }

  private normalizeDateRange(input: { from?: string; to?: string }): PlaybackHistoryDateRange {
    const from = input.from ? new Date(input.from) : undefined;
    const to = input.to ? new Date(input.to) : undefined;
    if (from && Number.isNaN(from.getTime())) {
      throw new PlaybackHistoryValidationError("from must be a valid date");
    }

    if (to && Number.isNaN(to.getTime())) {
      throw new PlaybackHistoryValidationError("to must be a valid date");
    }

    if (from && to && from.getTime() > to.getTime()) {
      throw new PlaybackHistoryValidationError("from must be before to");
    }

    return { from, to };
  }

  private normalizeLimit(limit: number | undefined, fallback: number) {
    const value = limit ?? fallback;
    if (!Number.isFinite(value) || value < 1) {
      throw new PlaybackHistoryValidationError("limit must be greater than zero");
    }

    return Math.min(Math.floor(value), 100);
  }

  private async resolveAndFlush(pending: PendingPlayback[]) {
    const rows: PlaybackHistoryWrite[] = [];
    for (const item of pending) {
      rows.push({
        ...item,
        track: await this.resolveTrack(item.provider, item.providerTrackId)
      });
    }

    await this.repository.flush(rows);
  }

  private async resolveTrack(provider: ProviderName, providerTrackId: string): Promise<TrackSummary> {
    try {
      const client = this.providerRegistry.getCatalogClient(provider);
      const track = await client.getTrack(providerTrackId);
      return await this.hydrateMissingAlbumImage(track, client);
    } catch {
      return {
        ref: {
          provider,
          id: providerTrackId
        },
        title: "Unknown track"
      };
    }
  }

  private async hydrateMissingAlbumImage(
    track: TrackSummary,
    client: CatalogProviderClient
  ): Promise<TrackSummary> {
    if (!track.album?.ref.id || this.hasImage(track.album.image)) {
      return track;
    }

    const album = await client.getAlbum(track.album.ref.id).catch(() => null);
    if (!album || !this.hasImage(album.image)) {
      return track;
    }

    return {
      ...track,
      image: track.image ?? album.image,
      album: {
        ...album,
        ...track.album,
        artists: track.album.artists ?? album.artists,
        image: album.image
      }
    };
  }

  private hasImage(image?: ImageRef) {
    return Boolean(image?.url || image?.artworkId);
  }

  private pendingKey(userId: number, playbackSessionId: string) {
    return `${userId}:${playbackSessionId}`;
  }

  private clearPendingForUser(userId: number) {
    const prefix = `${userId}:`;
    for (const key of this.pending.keys()) {
      if (key.startsWith(prefix)) {
        this.pending.delete(key);
      }
    }
  }

  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      void this.flush();
    }, this.flushDelayMs);
    this.flushTimer.unref?.();
  }
}
