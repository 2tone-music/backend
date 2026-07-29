import { describe, expect, it } from "bun:test";
import { mapSoundCloudPlaylistToAlbumDetail, mapSoundCloudSearchResults, mapSoundCloudSearchSuggestions } from "./mappers";
import type { SoundCloudPlaylist, SoundCloudSearchQueriesResponse, SoundCloudSearchResponse } from "./types";

const user = {
  id: 235534746,
  kind: "user" as const,
  username: "Overlain",
  permalink_url: "https://soundcloud.com/0verlain",
  avatar_url: "https://i1.sndcdn.com/avatar.jpg",
  verified: false
};

describe("SoundCloud playlist mappers", () => {
  it("maps v2 playlists to album-shaped summaries", () => {
    const response: SoundCloudSearchResponse = {
      collection: [{
        id: 1483046179,
        kind: "playlist",
        title: "Breakcore",
        permalink_url: "https://soundcloud.com/0verlain/sets/breakcore",
        artwork_url: "https://i1.sndcdn.com/artwork.jpg",
        duration: 2422805,
        track_count: 11,
        is_album: false,
        user
      }]
    };

    const mapped = mapSoundCloudSearchResults(response);

    expect(mapped.albums).toHaveLength(1);
    expect(mapped.albums[0]).toMatchObject({
      ref: {
        provider: "soundcloud",
        id: "1483046179",
        url: "https://soundcloud.com/0verlain/sets/breakcore"
      },
      title: "Breakcore",
      albumType: "unknown",
      numberOfItems: 11,
      durationMs: 2422805
    });
    expect(mapped.topHits[0]?.type).toBe("album");
  });

  it("maps full playlist tracks when present", () => {
    const playlist: SoundCloudPlaylist = {
      id: 1483046179,
      kind: "playlist",
      title: "Breakcore",
      is_album: false,
      user,
      tracks: [{
        id: 1002610966,
        kind: "track",
        title: "LEFT2B",
        full_duration: 142263,
        permalink_url: "https://soundcloud.com/left2b/left2b",
        user
      }]
    };

    const mapped = mapSoundCloudPlaylistToAlbumDetail(playlist);

    expect(mapped.tracks?.[0]).toMatchObject({
      ref: {
        provider: "soundcloud",
        id: "1002610966"
      },
      title: "LEFT2B",
      durationMs: 142263
    });
  });

  it("maps search query autocomplete to text suggestions", () => {
    const response: SoundCloudSearchQueriesResponse = {
      collection: [{
        output: "innerbloom",
        query: "innerbloom"
      }, {
        output: "sinn6r",
        query: "sinn6r"
      }, {
        output: null,
        query: "winner takes it all"
      }]
    };

    expect(mapSoundCloudSearchSuggestions(response)).toEqual({
      suggestions: [{
        value: "innerbloom"
      }, {
        value: "sinn6r"
      }, {
        value: "winner takes it all"
      }],
      directHits: []
    });
  });
});
