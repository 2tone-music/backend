import { describe, expect, it } from "bun:test";
import { SoundCloudClient } from "./client";
import { SoundCloudHttpClient } from "./http";
import type {
  SoundCloudLikesResponse,
  SoundCloudPlaylist,
  SoundCloudRelatedTracksResponse,
  SoundCloudSearchQueriesResponse,
  SoundCloudStreamResponse,
  SoundCloudTrack,
  SoundCloudTrackListResponse,
  SoundCloudUser,
  SoundCloudUserListResponse
} from "./types";

const user = {
  id: 1329263544,
  kind: "user" as const,
  username: "thatmountainclimber",
  permalink_url: "https://soundcloud.com/thatmountainclimber",
  avatar_url: "https://i1.sndcdn.com/avatar-large.jpg",
  followers_count: 1
};

const track = {
  id: 2049960472,
  kind: "track" as const,
  title: "first ever mashup - special & lost echoes",
  full_duration: 278962,
  permalink_url: "https://soundcloud.com/thatmountainclimber/first-ever-mashup-special-lost-echoes",
  playback_count: 15,
  user
} satisfies SoundCloudTrack;

describe("SoundCloudClient", () => {
  it("fetches artist profile details", async () => {
    const http = new SoundCloudHttpClient({
      apiBaseUrl: "https://api-v2.soundcloud.com",
      appLocale: "en",
      appVersion: "1782399945",
      clientId: "client-id"
    });
    const requests: Array<{ path: string; query?: Record<string, unknown> }> = [];

    http.get = async <TResponse>(path: string, query?: Record<string, unknown>) => {
      requests.push({ path, query });
      return {
        ...user,
        description: "mostly hard techno",
        city: "Krakow",
        country_code: "PL",
        verified: false
      } satisfies SoundCloudUser as TResponse;
    };

    const client = new SoundCloudClient(http);
    const result = await client.getArtist("1329263544");

    expect(requests).toEqual([{
      path: "users/1329263544",
      query: undefined
    }]);
    expect(result).toMatchObject({
      ref: {
        provider: "soundcloud",
        id: "1329263544",
        url: "https://soundcloud.com/thatmountainclimber"
      },
      name: "thatmountainclimber",
      description: "mostly hard techno",
      location: "Krakow, PL",
      stats: {
        followers: 1
      }
    });
  });

  it("fetches search suggestions from the query autocomplete endpoint", async () => {
    const http = new SoundCloudHttpClient({
      apiBaseUrl: "https://api-v2.soundcloud.com",
      appLocale: "en",
      appVersion: "1782399945",
      clientId: "client-id"
    });
    const requests: Array<{ path: string; query?: Record<string, unknown> }> = [];

    http.get = async <TResponse>(path: string, query?: Record<string, unknown>) => {
      requests.push({ path, query });
      return {
        collection: [{
          output: "innerbloom",
          query: "innerbloom"
        }, {
          output: "sinn6r",
          query: "sinn6r"
        }]
      } satisfies SoundCloudSearchQueriesResponse as TResponse;
    };

    const client = new SoundCloudClient(http);
    const result = await client.searchSuggestion("sinner");

    expect(requests).toEqual([{
      path: "search/queries",
      query: {
        q: "sinner",
        limit: 10,
        offset: 0,
        linked_partitioning: 1
      }
    }]);
    expect(result).toEqual({
      suggestions: [{
        value: "innerbloom"
      }, {
        value: "sinn6r"
      }],
      directHits: []
    });
  });

  it("fetches related tracks from the SoundCloud related endpoint", async () => {
    const http = new SoundCloudHttpClient({
      apiBaseUrl: "https://api-v2.soundcloud.com",
      appLocale: "en",
      appVersion: "1782399945",
      clientId: "client-id"
    });
    const requests: Array<{ path: string; query?: Record<string, unknown> }> = [];

    http.get = async <TResponse>(path: string, query?: Record<string, unknown>) => {
      requests.push({ path, query });
      return {
        collection: [{
          id: 2162233623,
          kind: "track",
          title: "SINNER",
          full_duration: 199811,
          permalink_url: "https://soundcloud.com/xvrl/sinner",
          playback_count: 23388,
          user: {
            id: 435142563,
            kind: "user",
            username: "Monarch",
            permalink_url: "https://soundcloud.com/xvrl"
          }
        }],
        next_href: "https://api-v2.soundcloud.com/tracks/2157008613/related?limit=10&offset=10"
      } satisfies SoundCloudRelatedTracksResponse as TResponse;
    };

    const client = new SoundCloudClient(http);
    const result = await client.getTrackRelated("2157008613", { cursor: "0", limit: 10 });

    expect(requests).toEqual([{
      path: "tracks/2157008613/related",
      query: {
        limit: 10,
        offset: 0,
        linked_partitioning: 1,
        user_id: expect.any(String)
      }
    }]);
    expect(result.page?.nextCursor).toBe("10");
    expect(result.data[0]).toMatchObject({
      ref: {
        provider: "soundcloud",
        id: "2162233623",
        url: "https://soundcloud.com/xvrl/sinner"
      },
      title: "SINNER",
      durationMs: 199811,
      artists: [{
        name: "Monarch"
      }]
    });
  });

  it("fetches uploaded artist tracks", async () => {
    const http = new SoundCloudHttpClient({
      apiBaseUrl: "https://api-v2.soundcloud.com",
      appLocale: "en",
      appVersion: "1782399945",
      clientId: "client-id"
    });
    const requests: Array<{ path: string; query?: Record<string, unknown> }> = [];

    http.get = async <TResponse>(path: string, query?: Record<string, unknown>) => {
      requests.push({ path, query });
      return {
        collection: [track],
        next_href: "https://api-v2.soundcloud.com/users/1329263544/tracks?offset=2025-03-09T01%3A45%3A49.000Z%2Ctracks%2C00000000002049960472&limit=20&representation="
      } satisfies SoundCloudTrackListResponse as TResponse;
    };

    const client = new SoundCloudClient(http);
    const result = await client.getArtistTracks("1329263544", { limit: 20 });

    expect(requests).toEqual([{
      path: "users/1329263544/tracks",
      query: {
        representation: "",
        limit: 20,
        offset: 0,
        linked_partitioning: 1
      }
    }]);
    expect(result.page?.nextCursor).toBe("2025-03-09T01:45:49.000Z,tracks,00000000002049960472");
    expect(result.data[0]).toMatchObject({
      ref: {
        provider: "soundcloud",
        id: "2049960472"
      },
      title: "first ever mashup - special & lost echoes"
    });
  });

  it("fetches artist liked tracks", async () => {
    const http = new SoundCloudHttpClient({
      apiBaseUrl: "https://api-v2.soundcloud.com",
      appLocale: "en",
      appVersion: "1782399945",
      clientId: "client-id"
    });
    const requests: Array<{ path: string; query?: Record<string, unknown> }> = [];

    http.get = async <TResponse>(path: string, query?: Record<string, unknown>) => {
      requests.push({ path, query });
      return {
        collection: [{
          created_at: "2026-06-22T12:35:20Z",
          kind: "like",
          track
        }],
        next_href: "https://api-v2.soundcloud.com/users/1329263544/likes?offset=liked-cursor&limit=10"
      } satisfies SoundCloudLikesResponse as TResponse;
    };

    const client = new SoundCloudClient(http);
    const cursor = "2026-06-04T23:02:32.277Z,user-track-likes,000-00000000001329263544-00000000001927740887";
    const result = await client.getArtistLikedTracks("1329263544", { cursor, limit: 10 });

    expect(requests).toEqual([{
      path: "users/1329263544/likes",
      query: {
        limit: 10,
        offset: cursor,
        linked_partitioning: 1
      }
    }]);
    expect(result.page?.nextCursor).toBe("liked-cursor");
    expect(result.data[0]?.ref.id).toBe("2049960472");
  });

  it("fetches artist followings", async () => {
    const http = new SoundCloudHttpClient({
      apiBaseUrl: "https://api-v2.soundcloud.com",
      appLocale: "en",
      appVersion: "1782399945",
      clientId: "client-id"
    });
    const requests: Array<{ path: string; query?: Record<string, unknown> }> = [];

    http.get = async <TResponse>(path: string, query?: Record<string, unknown>) => {
      requests.push({ path, query });
      return {
        collection: [{
          id: 1088220190,
          kind: "user",
          username: "hentairavegod",
          permalink_url: "https://soundcloud.com/hentairavegod",
          followers_count: 1093
        }],
        next_href: "https://api-v2.soundcloud.com/users/1329263544/followings?offset=1744809321518&limit=3"
      } satisfies SoundCloudUserListResponse as TResponse;
    };

    const client = new SoundCloudClient(http);
    const result = await client.getArtistFollowings("1329263544", { limit: 3 });

    expect(requests).toEqual([{
      path: "users/1329263544/followings",
      query: {
        limit: 3,
        offset: 0,
        linked_partitioning: 1
      }
    }]);
    expect(result.page?.nextCursor).toBe("1744809321518");
    expect(result.data[0]).toMatchObject({
      ref: {
        provider: "soundcloud",
        id: "1088220190"
      },
      name: "hentairavegod"
    });
  });

  it("fetches artist reposted tracks from the stream", async () => {
    const http = new SoundCloudHttpClient({
      apiBaseUrl: "https://api-v2.soundcloud.com",
      appLocale: "en",
      appVersion: "1782399945",
      clientId: "client-id"
    });
    const requests: Array<{ path: string; query?: Record<string, unknown> }> = [];

    http.get = async <TResponse>(path: string, query?: Record<string, unknown>) => {
      requests.push({ path, query });
      return {
        collection: [{
          created_at: "2026-06-22T12:33:39Z",
          type: "track-repost",
          track,
          user
        }, {
          created_at: "2026-06-22T12:35:20Z",
          type: "track",
          track,
          user
        }],
        next_href: "https://api-v2.soundcloud.com/stream/users/1329263544?offset=stream-cursor&limit=20"
      } satisfies SoundCloudStreamResponse as TResponse;
    };

    const client = new SoundCloudClient(http);
    const result = await client.getArtistReposts("1329263544", { limit: 20 });

    expect(requests).toEqual([{
      path: "stream/users/1329263544",
      query: {
        limit: 20,
        offset: 0,
        linked_partitioning: 1
      }
    }]);
    expect(result.page?.nextCursor).toBe("stream-cursor");
    expect(result.data).toHaveLength(1);
    expect(result.data[0]?.ref.id).toBe("2049960472");
  });

  it("hydrates ID-only playlist tracks for set details", async () => {
    const http = new SoundCloudHttpClient({
      apiBaseUrl: "https://api-v2.soundcloud.com",
      appLocale: "en",
      appVersion: "1782399945",
      clientId: "client-id"
    });
    const requests: Array<{ path: string; query?: Record<string, unknown> }> = [];

    http.get = async <TResponse>(path: string, query?: Record<string, unknown>) => {
      requests.push({ path, query });
      if (path === "playlists/1580551771") {
        return {
          id: 1580551771,
          kind: "playlist",
          title: "DnB Allstars 360",
          permalink_url: "https://soundcloud.com/dnballstars/sets/dnb-allstars-360",
          track_count: 3,
          user,
          tracks: [{
            id: 1962783511,
            kind: "track",
            title: "Slipz - Live at DnB Allstars 360",
            full_duration: 3548082,
            permalink_url: "https://soundcloud.com/dnballstars/slipz-live-at-dnb-allstars-360",
            user
          }, {
            id: 1413810505,
            kind: "track"
          }, {
            id: 1519458226,
            kind: "track"
          }]
        } satisfies SoundCloudPlaylist as TResponse;
      }

      return [{
        id: 1413810505,
        kind: "track",
        title: "Hydrated First Stub",
        full_duration: 123000,
        permalink_url: "https://soundcloud.com/example/hydrated-first-stub",
        user
      }, {
        id: 1519458226,
        kind: "track",
        title: "FINAL_LAP",
        full_duration: 192705,
        permalink_url: "https://soundcloud.com/ghostinthesystem/final_lap",
        user
      }, {
        id: 1962783511,
        kind: "track",
        title: "Slipz - Live at DnB Allstars 360",
        full_duration: 3548082,
        permalink_url: "https://soundcloud.com/dnballstars/slipz-live-at-dnb-allstars-360",
        user
      }] satisfies SoundCloudTrack[] as TResponse;
    };

    const client = new SoundCloudClient(http);
    const result = await client.getPlaylist("1580551771");

    expect(requests).toEqual([{
      path: "playlists/1580551771",
      query: {
        representation: "full"
      }
    }, {
      path: "tracks",
      query: {
        ids: "1962783511,1413810505,1519458226"
      }
    }]);
    expect(result.tracks?.map((item) => item.ref.id)).toEqual(["1962783511", "1413810505", "1519458226"]);
    expect(result.tracks?.map((item) => item.title)).toEqual([
      "Slipz - Live at DnB Allstars 360",
      "Hydrated First Stub",
      "FINAL_LAP"
    ]);
  });

  it("hydrates ID-only playlist tracks for set track pages", async () => {
    const http = new SoundCloudHttpClient({
      apiBaseUrl: "https://api-v2.soundcloud.com",
      appLocale: "en",
      appVersion: "1782399945",
      clientId: "client-id"
    });

    http.get = async <TResponse>(path: string) => {
      if (path === "playlists/1580551771") {
        return {
          id: 1580551771,
          kind: "playlist",
          title: "DnB Allstars 360",
          tracks: [{
            id: 1413810505,
            kind: "track"
          }, {
            id: 1519458226,
            kind: "track"
          }]
        } satisfies SoundCloudPlaylist as TResponse;
      }

      return [{
        id: 1519458226,
        kind: "track",
        title: "FINAL_LAP",
        full_duration: 192705,
        permalink_url: "https://soundcloud.com/ghostinthesystem/final_lap",
        user
      }, {
        id: 1413810505,
        kind: "track",
        title: "Hydrated First Stub",
        full_duration: 123000,
        permalink_url: "https://soundcloud.com/example/hydrated-first-stub",
        user
      }] satisfies SoundCloudTrack[] as TResponse;
    };

    const client = new SoundCloudClient(http);
    const result = await client.getAlbumTracks("1580551771");

    expect(result.data.map((item) => item.ref.id)).toEqual(["1413810505", "1519458226"]);
    expect(result.data.map((item) => item.title)).toEqual(["Hydrated First Stub", "FINAL_LAP"]);
  });
});
