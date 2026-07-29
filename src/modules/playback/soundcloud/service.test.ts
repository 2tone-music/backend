import { describe, expect, it } from "bun:test";
import type { SoundCloudClient, SoundCloudTranscoding } from "../../../providers/soundcloud";
import { SoundCloudPlaybackLeaseService, selectSoundCloudHlsTranscoding } from "./service";

const HLS_TRANSCODINGS: SoundCloudTranscoding[] = [
  {
    url: "https://example.com/abr",
    preset: "abr_sq",
    format: { protocol: "hls", mime_type: "audio/mpegurl" },
    snipped: false,
    quality: "sq"
  },
  {
    url: "https://example.com/aac",
    preset: "aac_160k",
    format: { protocol: "hls", mime_type: "audio/mp4" },
    snipped: false,
    quality: "sq"
  },
  {
    url: "https://example.com/mp3",
    preset: "mp3_1_0",
    format: { protocol: "hls", mime_type: "audio/mpeg" },
    snipped: false,
    quality: "sq"
  }
];

describe("SoundCloud playback transcoding selection", () => {
  it("prefers full HLS aac_160k over ABR and legacy mp3 fallbacks", () => {
    const selected = selectSoundCloudHlsTranscoding([
      {
        url: "https://example.com/progressive",
        preset: "mp3_1_0",
        format: {
          protocol: "progressive",
          mime_type: "audio/mpeg"
        },
        snipped: false,
        quality: "sq"
      },
      {
        url: "https://example.com/abr",
        preset: "abr_sq",
        format: {
          protocol: "hls",
          mime_type: "audio/mpegurl"
        },
        snipped: false,
        quality: "sq"
      },
      {
        url: "https://example.com/aac",
        preset: "aac_160k",
        format: {
          protocol: "hls",
          mime_type: "audio/mp4"
        },
        snipped: false,
        quality: "sq"
      },
      {
        url: "https://example.com/mp3",
        preset: "mp3_1_0",
        format: {
          protocol: "hls",
          mime_type: "audio/mpeg"
        },
        snipped: false,
        quality: "sq",
        is_legacy_transcoding: true
      }
    ]);

    expect(selected.url).toBe("https://example.com/aac");
  });

  it("picks the mp3 transcoding when low quality is requested", () => {
    expect(selectSoundCloudHlsTranscoding(HLS_TRANSCODINGS, "low").url).toBe("https://example.com/mp3");
  });

  it("keeps aac_160k for medium and high quality", () => {
    expect(selectSoundCloudHlsTranscoding(HLS_TRANSCODINGS, "medium").url).toBe("https://example.com/aac");
    expect(selectSoundCloudHlsTranscoding(HLS_TRANSCODINGS, "high").url).toBe("https://example.com/aac");
  });

  it("uses the requested lease quality when selecting a transcoding", async () => {
    const client = {
      getTrackPayload: async () => ({
        streamable: true,
        media: { transcodings: HLS_TRANSCODINGS },
        track_authorization: "auth"
      }),
      resolveTranscodingUrl: async () => ({ url: "https://example.com/stream.m3u8" })
    } as unknown as SoundCloudClient;
    const service = new SoundCloudPlaybackLeaseService(client);

    const lease = await service.createTrackLease({
      userId: 1,
      clientIp: "unknown",
      trackId: "track-id",
      request: { quality: "low" }
    });
    expect(lease.format).toBe("mp3_1_0");

    const fallback = await service.createTrackLease({
      userId: 1,
      clientIp: "unknown",
      trackId: "track-id",
      request: { quality: "not-a-quality" }
    });
    expect(fallback.format).toBe("aac_160k");
  });

  it("returns selected transcoding metadata for a lease", async () => {
    const client = {
      getTrackPayload: async () => ({
        streamable: true,
        media: {
          transcodings: [{
            url: "https://example.com/transcoding",
            preset: "aac_160k",
            format: {
              protocol: "hls",
              mime_type: "audio/mp4"
            },
            snipped: false,
            quality: "sq"
          }]
        }
      }),
      resolveTranscodingUrl: async () => ({ url: "https://example.com/stream.m3u8" })
    } as unknown as SoundCloudClient;
    const service = new SoundCloudPlaybackLeaseService(client);
    const lease = await service.createTrackLease({ userId: 1, clientIp: "unknown", trackId: "track-id" });

    await expect(service.getAudioMetadata(lease.token, new Headers(), 1)).resolves.toMatchObject({
      state: "ready",
      codec: "aac",
      format: "aac_160k",
      quality: "AAC 160 kbps",
      bitRateKbps: 160,
      source: "soundcloud-transcoding"
    });
  });
});
