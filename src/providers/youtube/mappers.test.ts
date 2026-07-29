import { describe, expect, it } from "bun:test";
import {
  mapExtractionToTrack,
  mapYtmAlbumToAlbumDetail,
  mapYtmArtistToArtist,
  mapYtmSearchResults
} from "./mappers";
import type { YouTubeExtraction, YtmAlbum, YtmArtist, YtmSearchItem } from "./types";

describe("YouTube Music search mappers", () => {
  it("maps song results to provider tracks with videoId refs", () => {
    const items: YtmSearchItem[] = [
      {
        resultType: "song",
        videoId: "dQw4w9WgXcQ",
        title: "Never Gonna Give You Up",
        artists: [{ name: "Rick Astley", id: "UCabc" }],
        album: { name: "Whenever You Need Somebody", id: "MPREb_album" },
        duration_seconds: 213,
        isExplicit: false,
        thumbnails: [
          { url: "https://i.ytimg.com/small.jpg", width: 60, height: 60 },
          { url: "https://i.ytimg.com/large.jpg", width: 544, height: 544 }
        ]
      }
    ];

    const mapped = mapYtmSearchResults(items);

    expect(mapped.tracks).toHaveLength(1);
    expect(mapped.tracks[0]).toMatchObject({
      ref: {
        provider: "youtube",
        id: "dQw4w9WgXcQ",
        url: "https://music.youtube.com/watch?v=dQw4w9WgXcQ"
      },
      title: "Never Gonna Give You Up",
      durationMs: 213_000
    });

    expect(mapped.tracks[0]?.image?.url).toBe("https://i.ytimg.com/large.jpg");
    expect(mapped.tracks[0]?.artists?.[0]?.name).toBe("Rick Astley");
  });

  it("drops song results without a videoId", () => {
    const items: YtmSearchItem[] = [{ resultType: "song", title: "broken", videoId: null }];
    expect(mapYtmSearchResults(items).tracks).toHaveLength(0);
  });

  it("maps album and artist results into their buckets", () => {
    const items: YtmSearchItem[] = [
      { resultType: "album", browseId: "MPREb_x", title: "An Album", type: "Album", artists: [{ name: "A" }] },
      { resultType: "artist", browseId: "UCxyz", artist: "An Artist" }
    ];
    const mapped = mapYtmSearchResults(items);
    expect(mapped.albums).toHaveLength(1);
    expect(mapped.albums[0]?.ref.id).toBe("MPREb_x");
    expect(mapped.artists).toHaveLength(1);
    expect(mapped.artists[0]?.ref.id).toBe("UCxyz");
  });
});

describe("YouTube Music album mapper", () => {
  it("maps an album with tracks into AlbumDetail", () => {
    const album: YtmAlbum = {
      title: "Whenever You Need Somebody",
      type: "Album",
      year: "1987",
      artists: [{ name: "Rick Astley", id: "UCabc" }],
      trackCount: 1,
      tracks: [
        {
          videoId: "dQw4w9WgXcQ",
          title: "Never Gonna Give You Up",
          duration_seconds: 213,
          trackNumber: 1
        }
      ]
    };

    const mapped = mapYtmAlbumToAlbumDetail(album, "MPREb_album");

    expect(mapped.ref).toMatchObject({ provider: "youtube", id: "MPREb_album" });
    expect(mapped.tracks).toHaveLength(1);
    expect(mapped.tracks?.[0]).toMatchObject({
      ref: { provider: "youtube", id: "dQw4w9WgXcQ" },
      trackNumber: 1,
      durationMs: 213_000
    });
  });
});

describe("YouTube Music artist mapper", () => {
  it("maps an artist with top songs and albums/singles into ArtistDetail", () => {
    const artist: YtmArtist = {
      name: "Rick Astley",
      description: "English singer",
      channelId: "UCC8BnOiXk_wwDcZ-ldUUryQ",
      thumbnails: [{ url: "https://i.ytimg.com/a.jpg", width: 540, height: 540 }],
      songs: {
        results: [
          { resultType: "song", videoId: "dQw4w9WgXcQ", title: "Never Gonna Give You Up", duration_seconds: 213 }
        ]
      },
      albums: {
        results: [{ resultType: "album", browseId: "MPREb_album", title: "Whenever You Need Somebody", year: "1987" }]
      },
      singles: {
        results: [{ resultType: "single", browseId: "MPREb_single", title: "Cry for Help", year: "1991" }]
      }
    };

    const detail = mapYtmArtistToArtist(artist, "UCC8BnOiXk_wwDcZ-ldUUryQ");

    expect(detail.ref).toMatchObject({ provider: "youtube", id: "UCC8BnOiXk_wwDcZ-ldUUryQ" });
    expect(detail.name).toBe("Rick Astley");
    expect(detail.tracks).toHaveLength(1);
    expect(detail.tracks?.[0]?.ref.id).toBe("dQw4w9WgXcQ");
    expect(detail.albums?.map((album) => album.ref.id)).toEqual(["MPREb_album", "MPREb_single"]);
  });

  it("maps a user-channel fallback into ArtistDetail", () => {
    const artist = {
      name: "ғɪʀɢɪ",
      channelId: "UCC8BnOiXk_wwDcZ-ldUUryQ",
      thumbnails: null,
      songs: {
        results: [
          {
            videoId: "Of5Ck-txunE",
            title: "Neo Cortex - I Want You (Ayrea Schranz Edit)",
            artists: [{ name: "ғɪʀɢɪ", id: "UCC8BnOiXk_wwDcZ-ldUUryQ" }],
            thumbnails: [{ url: "https://i.ytimg.com/vi/Of5Ck-txunE/hq720.jpg", width: 800, height: 450 }]
          }
        ]
      }
    } as YtmArtist;

    const detail = mapYtmArtistToArtist(artist, "UCC8BnOiXk_wwDcZ-ldUUryQ");

    expect(detail.name).toBe("ғɪʀɢɪ");
    expect(detail.image).toBeUndefined();
    expect(detail.albums).toBeUndefined();
    expect(detail.tracks?.[0]).toMatchObject({
      ref: { provider: "youtube", id: "Of5Ck-txunE" },
      title: "Neo Cortex - I Want You (Ayrea Schranz Edit)",
      artists: [{ ref: { provider: "youtube", id: "UCC8BnOiXk_wwDcZ-ldUUryQ" }, name: "ғɪʀɢɪ" }]
    });
  });
});

describe("YouTube extraction mapper", () => {
  it("builds a TrackDetail from a yt-dlp extraction", () => {
    const extraction: YouTubeExtraction = {
      videoId: "abc12345678",
      title: "Some Song",
      artists: ["Artist One", "Artist Two"],
      album: "Some Album",
      durationSeconds: 180,
      thumbnailUrl: "https://i.ytimg.com/x.jpg",
      artistChannelId: "UCprimary",
      format: "opus",
      streamUrl: "https://rr1.googlevideo.com/x",
      httpHeaders: {},
      ext: "webm",
      acodec: "opus",
      mimeType: "audio/webm",
      audioOptions: [],
      expiresAtMs: Date.now() + 1000
    };

    const track = mapExtractionToTrack(extraction);
    expect(track).toMatchObject({
      ref: { provider: "youtube", id: "abc12345678" },
      title: "Some Song",
      durationMs: 180_000
    });
    expect(track.artists?.map((artist) => artist.name)).toEqual(["Artist One", "Artist Two"]);

    expect(track.artists?.[0]?.ref.id).toBe("UCprimary");
    expect(track.artists?.[0]?.ref.url).toBe("https://music.youtube.com/channel/UCprimary");
    expect(track.artists?.[1]?.ref.id).toBe("");
  });
});
