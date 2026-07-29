import { describe, expect, it } from "bun:test";
import { PlaybackHistoryService } from "./service";
import type { PlaybackHistoryRepository, PlaybackHistoryWrite } from "./repository";
import type { ProviderRegistry } from "../../providers";
import type { TrackSummary } from "../../types/media";
import type { SessionView } from "../auth/repository";

function session(overrides: Partial<SessionView> = {}): SessionView {
  return {
    id: 1,
    userId: 42,
    username: "listener",
    displayName: "Listener",
    avatarUrl: null,
    role: "user",
    status: "active",
    playbackHistoryEnabled: true,
    scrobbleEachRepeat: false,
    tidalQuality: null,
    soundcloudQuality: null,
    youtubeQuality: null,
    expiresAt: new Date(Date.now() + 1000).toISOString(),
    revokedAt: null,
    ...overrides
  };
}

function service(flushed: PlaybackHistoryWrite[], trackOverride?: TrackSummary) {
  const repository = {
    setHistoryEnabled: async (_userId: number, enabled: boolean) => enabled,
    flush: async (rows: PlaybackHistoryWrite[]) => {
      flushed.push(...rows);
    },
    recent: async () => [],
    trackStats: async (_userId: number, provider: "tidal" | "soundcloud", providerTrackId: string) => ({
      provider,
      providerTrackId,
      totalPlays: 0,
      totalListenedMs: 0,
      lastPlayedAt: null
    }),
    summary: async (_userId: number, range: { from?: Date; to?: Date }) => ({
      totalPlays: range.from ? 1 : 0,
      totalListenedMs: 1000,
      uniqueTracks: 1,
      firstPlayedAt: null,
      lastPlayedAt: null,
      byProvider: []
    }),
    topTracks: async (_userId: number, limit: number) => Array.from({ length: limit }, (_, index) => ({
      provider: "soundcloud" as const,
      providerTrackId: String(index),
      track: {
        ref: {
          provider: "soundcloud" as const,
          id: String(index)
        },
        title: `Track ${index}`
      },
      totalPlays: 1,
      totalListenedMs: 1000,
      lastPlayedAt: null
    })),
    topArtists: async () => []
  } as unknown as PlaybackHistoryRepository;

  const registry = {
    getCatalogClient: (provider: "tidal" | "soundcloud" | "youtube") => ({
      getTrack: async (id: string) => trackOverride ?? ({
        ref: {
          provider,
          id
        },
        title: "Resolved Track",
        durationMs: 100000
      }),
      getAlbum: async (id: string) => ({
        ref: { provider, id },
        title: "Resolved album",
        image: {
          url: "https://images.example/album.jpg",
          width: 1280,
          height: 1280
        }
      })
    })
  } as unknown as ProviderRegistry;

  return new PlaybackHistoryService(repository, registry, 100000, 100);
}

describe("PlaybackHistoryService", () => {
  it("flushes listening progress before the 50 percent play threshold without counting a play", async () => {
    const flushed: PlaybackHistoryWrite[] = [];
    const playbackHistory = service(flushed);

    const result = await playbackHistory.recordProgress(session(), {
      playbackSessionId: "session-1",
      track: { ref: { provider: "soundcloud", id: "2116580226" } },
      listenedMs: 49000,
      durationMs: 100000
    });
    await playbackHistory.flush();

    expect(result).toEqual({
      accepted: true,
      tracked: true,
      countedAsPlay: false
    });
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.listenedMs).toBe(49000);
    expect(flushed[0]?.countedAsPlay).toBe(false);
  });

  it("flushes counted plays with a canonical provider snapshot", async () => {
    const flushed: PlaybackHistoryWrite[] = [];
    const playbackHistory = service(flushed);

    const result = await playbackHistory.recordProgress(session(), {
      playbackSessionId: "session-2",
      track: { ref: { provider: "soundcloud", id: "2116580226" } },
      listenedMs: 50000,
      durationMs: 100000,
      completed: true
    });

    expect(result.tracked).toBe(true);
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.countedAsPlay).toBe(true);
    expect(flushed[0]?.track.title).toBe("Resolved Track");
  });

  it("flushes counted YouTube plays with a canonical provider snapshot", async () => {
    const flushed: PlaybackHistoryWrite[] = [];
    const playbackHistory = service(flushed);

    const result = await playbackHistory.recordProgress(session(), {
      playbackSessionId: "session-youtube",
      track: { ref: { provider: "youtube", id: "Of5Ck-txunE" } },
      listenedMs: 50000,
      durationMs: 100000,
      completed: true
    });

    expect(result.tracked).toBe(true);
    expect(flushed).toHaveLength(1);
    expect(flushed[0]?.provider).toBe("youtube");
    expect(flushed[0]?.providerTrackId).toBe("Of5Ck-txunE");
  });

  it("hydrates an album cover missing from a canonical track relationship", async () => {
    const flushed: PlaybackHistoryWrite[] = [];
    const playbackHistory = service(flushed, {
      ref: { provider: "tidal", id: "539135264" },
      title: "UUU AAA",
      durationMs: 117000,
      album: {
        ref: { provider: "tidal", id: "539135258" },
        title: "UUU AAA"
      }
    });

    await playbackHistory.recordProgress(session(), {
      playbackSessionId: "session-missing-album-cover",
      track: { ref: { provider: "tidal", id: "539135264" } },
      listenedMs: 60000,
      durationMs: 117000,
      completed: true
    });

    expect(flushed[0]?.track.image?.url).toBe("https://images.example/album.jpg");
    expect(flushed[0]?.track.album?.image?.url).toBe("https://images.example/album.jpg");
  });

  it("honors the user opt-in flag", async () => {
    const flushed: PlaybackHistoryWrite[] = [];
    const playbackHistory = service(flushed);

    const result = await playbackHistory.recordProgress(session({ playbackHistoryEnabled: false }), {
      playbackSessionId: "session-3",
      track: { ref: { provider: "soundcloud", id: "2116580226" } },
      listenedMs: 90000,
      durationMs: 100000,
      completed: true
    });

    expect(result).toEqual({
      accepted: true,
      tracked: false,
      countedAsPlay: true,
      reason: "playback_history_disabled"
    });
    expect(flushed).toHaveLength(0);
  });

  it("drops queued plays when history is disabled before the queue flushes", async () => {
    const flushed: PlaybackHistoryWrite[] = [];
    const playbackHistory = service(flushed);

    await playbackHistory.recordProgress(session(), {
      playbackSessionId: "session-4",
      track: { ref: { provider: "soundcloud", id: "2116580226" } },
      listenedMs: 80000,
      durationMs: 100000
    });
    await playbackHistory.setHistoryEnabled(42, false);
    await playbackHistory.flush();

    expect(flushed).toHaveLength(0);
  });

  it("rejects inverted aggregate date ranges", async () => {
    const playbackHistory = service([]);

    expect(() => playbackHistory.summary(42, {
      from: "2026-06-05T12:00:00.000Z",
      to: "2026-06-04T12:00:00.000Z"
    })).toThrow("from must be before to");
  });

  it("clamps aggregate limits to 100", async () => {
    const playbackHistory = service([]);

    const tracks = await playbackHistory.topTracks(42, { limit: 200 });

    expect(tracks).toHaveLength(100);
  });
});
