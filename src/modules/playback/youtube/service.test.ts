import { afterEach, describe, expect, it } from "bun:test";
import { parseYouTubeId, YouTubeMusicClient } from "../../../providers/youtube";
import type { YtDlpExtractor } from "../../../providers/youtube/extractor";
import type { YouTubeExtraction } from "../../../providers/youtube/types";
import { YouTubePlaybackLeaseService } from "./service";

function fakeExtraction(overrides: Partial<YouTubeExtraction> = {}): YouTubeExtraction {
  return {
    videoId: "dQw4w9WgXcQ",
    title: "Never Gonna Give You Up",
    artists: ["Rick Astley"],
    album: "Whenever You Need Somebody",
    durationSeconds: 213,
    thumbnailUrl: "https://i.ytimg.com/x.jpg",
    format: "opus",
    streamUrl: "https://rr1.googlevideo.com/videoplayback?expire=9999999999",
    httpHeaders: { "User-Agent": "test-agent" },
    ext: "webm",
    acodec: "opus",
    mimeType: "audio/webm",
    audioOptions: [],
    expiresAtMs: Date.now() + 60_000,
    ...overrides
  };
}

function makeExtractor(extraction: YouTubeExtraction): YtDlpExtractor {
  return {
    extract: async () => extraction
  } as unknown as YtDlpExtractor;
}

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("YouTubePlaybackLeaseService", () => {
  it("creates a FILE lease pointing at the proxy manifest endpoint", async () => {
    const audioOptions = [
      { itag: "251", codec: "opus", container: "webm", bitrateKbps: 143 },
      { itag: "140", codec: "mp4a.40.2", container: "m4a", bitrateKbps: 129 }
    ];
    const service = new YouTubePlaybackLeaseService(makeExtractor(fakeExtraction({ audioOptions })), "opus");
    const lease = await service.createTrackLease({ userId: 1, clientIp: "1.2.3.4", trackId: "dQw4w9WgXcQ" });

    expect(lease.provider).toBe("youtube");
    expect(lease.manifestType).toBe("FILE");
    expect(lease.manifestUrl).toContain(`/playback/youtube/leases/${lease.token}/manifest`);
    expect(lease.mimeType).toBe("audio/webm");
    expect(lease.audioOptions).toEqual(audioOptions);
  });

  it("proxies the upstream stream and forwards the Range header", async () => {
    const service = new YouTubePlaybackLeaseService(makeExtractor(fakeExtraction()), "opus");
    const lease = await service.createTrackLease({ userId: 7, clientIp: "unknown", trackId: "dQw4w9WgXcQ" });

    const seen: { range: string | null; userAgent: string | null } = { range: null, userAgent: null };
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      seen.range = headers.get("range");
      seen.userAgent = headers.get("user-agent");
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 206,
        headers: {
          "content-range": "bytes 0-2/3",
          "content-length": "3"
        }
      });
    }) as typeof fetch;

    const requestHeaders = new Headers({ range: "bytes=0-2" });
    const response = await service.getManifestResponse(lease.token, requestHeaders, 7);

    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 0-2/3");
    expect(response.headers.get("accept-ranges")).toBe("bytes");
    expect(response.headers.get("content-type")).toBe("audio/webm");
    expect(seen.range).toBe("bytes=0-2");
    expect(seen.userAgent).toBe("test-agent");
  });

  it("passes a valid requested quality itag to the extractor and ignores invalid ones", async () => {
    const seen: unknown[] = [];
    const extractor = {
      extract: async (_videoId: string, _format: string, quality?: string) => {
        seen.push(quality);
        return fakeExtraction();
      }
    } as unknown as YtDlpExtractor;
    const service = new YouTubePlaybackLeaseService(extractor, "opus");

    await service.createTrackLease({ userId: 1, clientIp: "unknown", trackId: "dQw4w9WgXcQ", request: { quality: "250" } });
    await service.createTrackLease({ userId: 1, clientIp: "unknown", trackId: "dQw4w9WgXcQ", request: { quality: "999" } });
    await service.createTrackLease({ userId: 1, clientIp: "unknown", trackId: "dQw4w9WgXcQ" });

    expect(seen).toEqual(["250", undefined, undefined]);
  });

  it("rejects a lease requested by a different user", async () => {
    const service = new YouTubePlaybackLeaseService(makeExtractor(fakeExtraction()), "opus");
    const lease = await service.createTrackLease({ userId: 1, clientIp: "unknown", trackId: "dQw4w9WgXcQ" });

    await expect(service.getManifestResponse(lease.token, new Headers(), 2)).rejects.toThrow();
  });

  it("returns yt-dlp audio metadata for a lease", async () => {
    const service = new YouTubePlaybackLeaseService(makeExtractor(fakeExtraction({
      acodec: "opus",
      mimeType: "audio/webm",
      bitrateKbps: 160
    })), "opus");
    const lease = await service.createTrackLease({ userId: 1, clientIp: "unknown", trackId: "dQw4w9WgXcQ" });

    await expect(service.getAudioMetadata(lease.token, new Headers(), 1)).resolves.toMatchObject({
      state: "ready",
      codec: "opus",
      format: "opus",
      quality: "OPUS 160 kbps",
      bitRateKbps: 160,
      source: "yt-dlp"
    });
  });
});

describe("parseYouTubeId", () => {
  it("parses bare video ids and YouTube Music watch URLs as tracks", () => {
    expect(parseYouTubeId("dQw4w9WgXcQ")).toEqual({ type: "track", id: "dQw4w9WgXcQ" });
    expect(parseYouTubeId("https://music.youtube.com/watch?v=dQw4w9WgXcQ")).toEqual({
      type: "track",
      id: "dQw4w9WgXcQ"
    });
  });

  it("parses album, artist and playlist URLs", () => {
    expect(parseYouTubeId("UCabcdefghijklmopqrstuv")).toEqual({
      type: "artist",
      id: "UCabcdefghijklmopqrstuv"
    });
    expect(parseYouTubeId("https://music.youtube.com/browse/MPREb_x")).toEqual({ type: "album", id: "MPREb_x" });
    expect(parseYouTubeId("https://music.youtube.com/channel/UCxyz")).toEqual({ type: "artist", id: "UCxyz" });
    expect(parseYouTubeId("https://music.youtube.com/browse/UCxyz")).toEqual({ type: "artist", id: "UCxyz" });
    expect(parseYouTubeId("https://music.youtube.com/playlist?list=OLAK5uy_x")).toEqual({
      type: "playlist",
      id: "OLAK5uy_x"
    });
  });

  it("rejects non-YouTube URLs", () => {
    expect(parseYouTubeId("https://soundcloud.com/foo/bar")).toBeNull();
    expect(parseYouTubeId("not a url")).toBeNull();
  });

  it("rejects regular YouTube URLs", () => {
    expect(parseYouTubeId("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).toBeNull();
    expect(parseYouTubeId("https://www.youtube.com/channel/UCxyz")).toBeNull();
    expect(parseYouTubeId("https://youtu.be/dQw4w9WgXcQ")).toBeNull();
    expect(parseYouTubeId("https://yt.be/dQw4w9WgXcQ")).toBeNull();
    expect(parseYouTubeId("https://youtube.com/shorts/dQw4w9WgXcQ")).toBeNull();
    expect(parseYouTubeId("https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ")).toBeNull();
  });
});

describe("YouTubeMusicClient.resolveUrl", () => {
  it("looks up YouTube Music artist handles and resolves their canonical channel id", async () => {
    const client = new YouTubeMusicClient({
      resolveArtistHandle: async () => ({ channelId: "UCaliaschannel" })
    } as never, {} as never, {} as never);

    await expect(client.resolveUrl("https://music.youtube.com/@artist")).resolves.toEqual({
      provider: "youtube",
      type: "artist",
      id: "UCaliaschannel"
    });
  });

  it("rejects regular YouTube handles", async () => {
    const client = new YouTubeMusicClient({
      resolveArtistHandle: async () => ({ channelId: "UCaliaschannel" })
    } as never, {} as never, {} as never);

    await expect(client.resolveUrl("https://www.youtube.com/@artist")).rejects.toThrow();
  });

  it("pages YouTube Music artist tracks", async () => {
    const client = new YouTubeMusicClient({
      getArtistTracks: async (_id: string, options?: { cursor?: string; limit?: number }) => {
        expect(options).toEqual({ cursor: "3", limit: 3 });
        return {
          results: [
            {
              videoId: "e8Z5Acp_Lk4",
              title: "hit my heart",
              artists: [{ name: "firgi", id: "UCC8BnOiXk_wwDcZ-ldUUryQ" }]
            }
          ],
          nextCursor: "6"
        };
      }
    } as never, {} as never, {} as never);

    const page = await client.getArtistTracks("UCC8BnOiXk_wwDcZ-ldUUryQ", { cursor: "3", limit: 3 });

    expect(page.page?.nextCursor).toBe("6");
    expect(page.data[0]).toMatchObject({
      ref: { provider: "youtube", id: "e8Z5Acp_Lk4" },
      title: "hit my heart",
      artists: [{ ref: { provider: "youtube", id: "UCC8BnOiXk_wwDcZ-ldUUryQ" }, name: "firgi" }]
    });
  });
});
