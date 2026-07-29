import { describe, expect, it } from "bun:test";
import type { ProviderRegistry } from "../../providers";
import type { TrackSummary } from "../../types/media";
import type { LibraryRepository } from "./repository";
import { LibraryService } from "./service";
import type { LikedTrackItem, TrackLikeRef } from "./types";

const resolvedTrack: TrackSummary = {
  ref: {
    provider: "soundcloud",
    id: "track-1",
    url: "https://soundcloud.com/example/track-1"
  },
  title: "Resolved Track",
  artists: [{
    ref: {
      provider: "soundcloud",
      id: "artist-1"
    },
    name: "Artist"
  }],
  durationMs: 123000
};

const resolvedTrackWithAlbum: TrackSummary = {
  ...resolvedTrack,
  album: {
    ref: {
      provider: "soundcloud",
      id: "album-1"
    },
    title: "Album"
  }
};

function likedItem(track: TrackSummary = resolvedTrack): LikedTrackItem {
  return {
    provider: track.ref.provider,
    trackId: track.ref.id,
    track,
    likedAt: "2026-06-13T12:00:00.000Z"
  };
}

function createService(options: {
  existing?: LikedTrackItem | null;
  likedIds?: Set<string>;
  resolveFails?: boolean;
  resolvedTrack?: TrackSummary;
} = {}) {
  const calls = {
    getLikedTrack: 0,
    countLikedTracks: 0,
    likeTrack: 0,
    unlikeTrack: 0,
    contains: 0,
    containsMany: 0,
    getTrack: 0,
    getAlbum: 0
  };

  const repository = {
    getLikedTrack: async () => {
      calls.getLikedTrack += 1;
      return options.existing ?? null;
    },
    listLikedTracks: async () => ({ data: [], page: undefined }),
    countLikedTracks: async () => {
      calls.countLikedTracks += 1;
      return 12;
    },
    likeTrack: async (_userId: number, track: TrackSummary) => {
      calls.likeTrack += 1;
      return likedItem(track);
    },
    unlikeTrack: async () => {
      calls.unlikeTrack += 1;
    },
    contains: async () => {
      calls.contains += 1;
      return true;
    },
    containsMany: async (_userId: number, tracks: TrackLikeRef[]) => {
      calls.containsMany += 1;
      return new Set(tracks
        .filter((track) => options.likedIds?.has(`${track.provider}:${track.id}`))
        .map((track) => `${track.provider}:${track.id}`));
    }
  } as unknown as LibraryRepository;

  const registry = {
    getCatalogClient: () => ({
      getTrack: async () => {
        calls.getTrack += 1;
        if (options.resolveFails) {
          throw new Error("not found");
        }

        return options.resolvedTrack ?? resolvedTrack;
      },
      getAlbum: async (id: string) => {
        calls.getAlbum += 1;
        return {
          ref: {
            provider: "soundcloud",
            id
          },
          title: "Album",
          image: {
            url: "https://img.example/album.jpg",
            width: 500,
            height: 500
          },
          albumType: "album"
        };
      }
    })
  } as unknown as ProviderRegistry;

  return {
    calls,
    service: new LibraryService(repository, registry)
  };
}

describe("LibraryService", () => {
  it("creates a liked track with the provider snapshot", async () => {
    const { calls, service } = createService();

    const result = await service.likeTrack(42, "soundcloud", "track-1");

    expect(result.liked).toBe(true);
    expect(result.track.title).toBe("Resolved Track");
    expect(calls.getTrack).toBe(1);
    expect(calls.likeTrack).toBe(1);
  });

  it("creates a liked YouTube track with the provider snapshot", async () => {
    const youtubeTrack: TrackSummary = {
      ...resolvedTrack,
      ref: {
        provider: "youtube",
        id: "Of5Ck-txunE",
        url: "https://music.youtube.com/watch?v=Of5Ck-txunE"
      }
    };
    const { calls, service } = createService({ resolvedTrack: youtubeTrack });

    const result = await service.likeTrack(42, "youtube", "Of5Ck-txunE");

    expect(result.liked).toBe(true);
    expect(result.provider).toBe("youtube");
    expect(result.trackId).toBe("Of5Ck-txunE");
    expect(calls.getTrack).toBe(1);
    expect(calls.likeTrack).toBe(1);
  });

  it("hydrates missing album cover before storing a liked track", async () => {
    const { calls, service } = createService({ resolvedTrack: resolvedTrackWithAlbum });

    const result = await service.likeTrack(42, "soundcloud", "track-1");

    expect(result.track.album?.image?.url).toBe("https://img.example/album.jpg");
    expect(result.track.image?.url).toBe("https://img.example/album.jpg");
    expect(calls.getTrack).toBe(1);
    expect(calls.getAlbum).toBe(1);
    expect(calls.likeTrack).toBe(1);
  });

  it("returns the liked track count", async () => {
    const { calls, service } = createService();

    await expect(service.countLikedTracks(42)).resolves.toEqual({
      count: 12
    });
    expect(calls.countLikedTracks).toBe(1);
  });

  it("returns the existing row when liking the same track again", async () => {
    const { calls, service } = createService({ existing: likedItem() });

    const result = await service.likeTrack(42, "soundcloud", "track-1");

    expect(result.liked).toBe(true);
    expect(result.trackId).toBe("track-1");
    expect(calls.getTrack).toBe(0);
    expect(calls.likeTrack).toBe(0);
  });

  it("unlikes tracks idempotently", async () => {
    const { calls, service } = createService();

    const result = await service.unlikeTrack(42, "soundcloud", "track-1");

    expect(result).toEqual({
      liked: false,
      provider: "soundcloud",
      trackId: "track-1"
    });
    expect(calls.unlikeTrack).toBe(1);
  });

  it("checks single and batch liked state", async () => {
    const { calls, service } = createService({
      likedIds: new Set(["soundcloud:track-1"])
    });

    await expect(service.contains(42, "soundcloud", "track-1")).resolves.toEqual({
      liked: true,
      provider: "soundcloud",
      trackId: "track-1"
    });
    await expect(service.containsMany(42, [
      { provider: "soundcloud", id: "track-1" },
      { provider: "tidal", id: "track-2" },
      { provider: "youtube", id: "Of5Ck-txunE" }
    ])).resolves.toEqual([
      { provider: "soundcloud", id: "track-1", liked: true },
      { provider: "tidal", id: "track-2", liked: false },
      { provider: "youtube", id: "Of5Ck-txunE", liked: false }
    ]);
    expect(calls.contains).toBe(1);
    expect(calls.containsMany).toBe(1);
  });

  it("does not like unresolved provider tracks", async () => {
    const { calls, service } = createService({ resolveFails: true });

    await expect(service.likeTrack(42, "soundcloud", "missing")).rejects.toThrow("Track could not be resolved");
    expect(calls.likeTrack).toBe(0);
  });
});
