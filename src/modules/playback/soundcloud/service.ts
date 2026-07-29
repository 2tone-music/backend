import type { SoundCloudClient } from "../../../providers/soundcloud";
import { SoundCloudApiError, SoundCloudPlaybackError, type SoundCloudTranscoding } from "../../../providers/soundcloud";
import { parseSoundCloudQuality, type SoundCloudQuality } from "../quality";
import type { PlaybackAudioMetadata, PlaybackAudioMetadataNotifier, PlaybackCacheStats, ProviderPlaybackLeaseService, ProviderPlaybackStats } from "../core";

export type CreateSoundCloudPlaybackLeaseInput = {
  userId: number;
  clientIp: string;
  trackId: string;
  preferOriginalDownload?: boolean;
  request?: { quality?: string };
};

export type SoundCloudPlaybackLeaseManifestType = "HLS" | "FILE";

export type SoundCloudPlaybackLeaseView = {
  provider: "soundcloud";
  token: string;
  trackId: string;
  manifestType: SoundCloudPlaybackLeaseManifestType;
  manifestUrl: string;
  expiresAt: string;
  format?: string;
  mimeType?: string;
};

type SoundCloudPlaybackLease = {
  token: string;
  userId: number;
  clientIp: string;
  trackId: string;
  manifestUrl: string;
  format?: string;
  mimeType?: string;
  expiresAt: number;
  createdAt: number;
  lastAccessedAt: number;
};

const LEASE_TTL_MS = 2 * 60 * 60 * 1000;

function randomToken(bytes = 24) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (value) => value.toString(16).padStart(2, "0")).join("");
}

function emptyCacheStats(): PlaybackCacheStats {
  return {
    entries: 0,
    currentBytes: 0,
    maxBytes: 0,
    hits: 0,
    misses: 0,
    writes: 0,
    evictions: 0,
    inFlight: 0
  };
}

function toClientIp(value: string | null | undefined) {
  return value?.trim() || "unknown";
}

function extractClientIp(headers: Headers) {
  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor) {
    return toClientIp(forwardedFor.split(",")[0]);
  }

  return toClientIp(headers.get("x-real-ip"));
}

function codecFromSoundCloudFormat(format: string | undefined, mimeType: string | undefined) {
  const normalizedFormat = format?.toLowerCase() ?? "";
  const normalizedMime = mimeType?.toLowerCase() ?? "";
  if (normalizedFormat.includes("aac") || normalizedMime.includes("mp4") || normalizedMime.includes("aac")) return "aac";
  if (normalizedFormat.includes("opus") || normalizedFormat === "abr_sq" || normalizedMime.includes("opus")) return "opus";
  if (normalizedFormat.includes("mp3") || normalizedMime.includes("mpeg")) return "mp3";
  if (normalizedFormat.includes("flac") || normalizedMime.includes("flac")) return "flac";
  if (normalizedFormat.includes("wav") || normalizedMime.includes("wav")) return "pcm";
  if (normalizedFormat.includes("alac")) return "alac";
  return undefined;
}

function bitrateFromSoundCloudFormat(format: string | undefined) {
  const match = format?.match(/(\d+)k/i);
  if (match) return Number(match[1]);
  if (format === "abr_sq") return 160;
  return undefined;
}

function describeSoundCloudAudioMetadata(format: string | undefined, mimeType: string | undefined, createdAt: number): PlaybackAudioMetadata {
  const codec = codecFromSoundCloudFormat(format, mimeType);
  const bitRateKbps = bitrateFromSoundCloudFormat(format);
  const codecLabel = codec ? codec.toUpperCase() : undefined;
  return {
    state: "ready",
    codec,
    format,
    quality: [codecLabel, bitRateKbps ? `${bitRateKbps} kbps` : undefined].filter(Boolean).join(" ") || format || mimeType,
    bitRateKbps,
    source: "soundcloud-transcoding",
    probedAt: new Date(createdAt).toISOString()
  };
}

const PRESET_PREFERENCE: Record<SoundCloudQuality, readonly string[]> = {
  low: ["mp3_1_0", "abr_sq", "aac_160k"],
  medium: ["aac_160k", "abr_sq", "mp3_1_0"],
  high: ["aac_160k", "abr_sq", "mp3_1_0"]
};

function transcodingScore(transcoding: SoundCloudTranscoding, quality: SoundCloudQuality) {
  const protocol = transcoding.format?.protocol?.toLowerCase();
  if (protocol !== "hls") {
    return -1_000;
  }

  let score = 0;
  if (transcoding.snipped === false) score += 1_000;
  const preference = PRESET_PREFERENCE[quality];
  const rank = transcoding.preset ? preference.indexOf(transcoding.preset) : -1;
  if (rank >= 0) score += (preference.length - rank) * 200;
  if (transcoding.quality === "sq") score += 50;
  if (!transcoding.is_legacy_transcoding) score += 25;

  return score;
}

const ORIGINAL_DOWNLOAD_FORMAT_BY_EXT: Record<string, { format: string; mimeType: string }> = {
  wav: { format: "wav", mimeType: "audio/wav" },
  wave: { format: "wav", mimeType: "audio/wav" },
  flac: { format: "flac", mimeType: "audio/flac" },
  aif: { format: "aiff", mimeType: "audio/aiff" },
  aiff: { format: "aiff", mimeType: "audio/aiff" },
  alac: { format: "alac", mimeType: "audio/mp4" },
  m4a: { format: "m4a", mimeType: "audio/mp4" },
  mp4: { format: "m4a", mimeType: "audio/mp4" },
  mp3: { format: "mp3", mimeType: "audio/mpeg" },
  ogg: { format: "ogg", mimeType: "audio/ogg" },
  opus: { format: "opus", mimeType: "audio/ogg" }
};

export function describeSoundCloudOriginalDownload(redirectUri: string) {
  let pathname = redirectUri;
  try {
    pathname = new URL(redirectUri).pathname;
  } catch {}
  const ext = pathname.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  return ORIGINAL_DOWNLOAD_FORMAT_BY_EXT[ext] ?? {
    format: ext || "original",
    mimeType: "application/octet-stream"
  };
}

export function selectSoundCloudHlsTranscoding(transcodings: SoundCloudTranscoding[], quality: SoundCloudQuality = "medium") {
  const selected = transcodings
    .filter((transcoding) => transcoding.url && transcoding.format?.protocol?.toLowerCase() === "hls")
    .sort((left, right) => transcodingScore(right, quality) - transcodingScore(left, quality))[0];

  if (!selected) {
    throw new SoundCloudPlaybackError("SoundCloud track does not expose an HLS transcoding");
  }

  return selected;
}

export class SoundCloudPlaybackLeaseService
  implements ProviderPlaybackLeaseService<CreateSoundCloudPlaybackLeaseInput, SoundCloudPlaybackLeaseView> {
  private readonly leases = new Map<string, SoundCloudPlaybackLease>();

  constructor(
    private readonly client: SoundCloudClient,
    private readonly audioMetadataNotifier?: PlaybackAudioMetadataNotifier
  ) {}

  async createTrackLease(input: CreateSoundCloudPlaybackLeaseInput): Promise<SoundCloudPlaybackLeaseView> {
    this.pruneExpiredLeases();
    const track = await this.client.getTrackPayload(input.trackId);
    const isStreamable = track.streamable !== false;

    if (input.preferOriginalDownload && track.downloadable === true && track.has_downloads_left === true) {
      try {
        const original = await this.client.getTrackOriginalDownload(input.trackId);
        if (original.redirectUri) {
          const meta = describeSoundCloudOriginalDownload(original.redirectUri);
          return this.storeLease(input, {
            manifestType: "FILE",
            manifestUrl: original.redirectUri,
            format: meta.format,
            mimeType: meta.mimeType
          });
        }
      } catch (error) {

        const status = error instanceof SoundCloudApiError ? error.status : undefined;
        const authFailure = status === 401 || status === 403;
        console.warn("SoundCloud original download unavailable, falling back to HLS", {
          trackId: input.trackId,
          status,
          reason: authFailure
            ? "oauth token missing/expired — re-grab SOUNDCLOUD_OAUTH_ACCESS_TOKEN"
            : "download unavailable",
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }

    if (!isStreamable) {
      throw new SoundCloudPlaybackError("SoundCloud track is not streamable");
    }

    const quality = parseSoundCloudQuality(input.request?.quality) ?? "medium";
    const transcoding = selectSoundCloudHlsTranscoding(track.media?.transcodings ?? [], quality);
    if (!transcoding.url) {
      throw new SoundCloudPlaybackError("SoundCloud track does not expose an HLS transcoding");
    }

    const response = await this.client.resolveTranscodingUrl(transcoding.url, track.track_authorization ?? undefined);
    if (!response.url) {
      throw new SoundCloudPlaybackError("SoundCloud transcoding response did not include a playback URL");
    }

    return this.storeLease(input, {
      manifestType: "HLS",
      manifestUrl: response.url,
      format: transcoding.preset,
      mimeType: transcoding.format?.mime_type
    });
  }

  private storeLease(
    input: CreateSoundCloudPlaybackLeaseInput,
    details: {
      manifestType: SoundCloudPlaybackLeaseManifestType;
      manifestUrl: string;
      format?: string;
      mimeType?: string;
    }
  ): SoundCloudPlaybackLeaseView {
    const now = Date.now();
    const token = randomToken();
    const lease: SoundCloudPlaybackLease = {
      token,
      userId: input.userId,
      clientIp: input.clientIp,
      trackId: input.trackId,
      manifestUrl: details.manifestUrl,
      format: details.format,
      mimeType: details.mimeType,
      createdAt: now,
      lastAccessedAt: now,
      expiresAt: now + LEASE_TTL_MS
    };
    this.leases.set(token, lease);
    const audioMetadata = describeSoundCloudAudioMetadata(lease.format, lease.mimeType, lease.createdAt);
    if (this.audioMetadataNotifier) {
      setTimeout(() => this.audioMetadataNotifier?.({
        userId: lease.userId,
        provider: "soundcloud",
        leaseToken: lease.token,
        trackId: lease.trackId,
        metadata: audioMetadata
      }), 0);
    }

    return {
      provider: "soundcloud",
      token,
      trackId: input.trackId,
      manifestType: details.manifestType,
      manifestUrl: details.manifestUrl,
      expiresAt: new Date(lease.expiresAt).toISOString(),
      format: details.format,
      mimeType: details.mimeType
    };
  }

  async getManifestResponse(leaseToken: string, headers: Headers, requesterUserId: number) {
    const lease = this.getLeaseOrThrow(leaseToken, headers, requesterUserId);
    lease.lastAccessedAt = Date.now();
    lease.expiresAt = Date.now() + LEASE_TTL_MS;

    return Response.redirect(lease.manifestUrl, 302);
  }

  async getContentResponse(): Promise<Response> {
    throw new SoundCloudPlaybackError("SoundCloud content is served directly from the signed manifest URL");
  }

  async getAudioMetadata(leaseToken: string, headers: Headers, requesterUserId: number): Promise<PlaybackAudioMetadata> {
    const lease = this.getLeaseOrThrow(leaseToken, headers, requesterUserId);
    return describeSoundCloudAudioMetadata(lease.format, lease.mimeType, lease.createdAt);
  }

  async getCacheStats(): Promise<PlaybackCacheStats> {
    return emptyCacheStats();
  }

  getPlaybackStats(): ProviderPlaybackStats {
    return {
      provider: "soundcloud",
      leases: this.leases.size,
      manifestCacheEntries: 0,
      warmingManifests: 0,
      reservedPlaybackAccounts: 0,
      accountQueueDepth: null
    };
  }

  private getLeaseOrThrow(leaseToken: string, headers: Headers, requesterUserId: number) {
    this.pruneExpiredLeases();
    const lease = this.leases.get(leaseToken);
    if (!lease) {
      throw new SoundCloudPlaybackError("SoundCloud playback lease not found or expired");
    }

    if (lease.userId !== requesterUserId) {
      throw new SoundCloudPlaybackError("SoundCloud playback lease does not belong to the current user");
    }

    const clientIp = extractClientIp(headers);
    if (lease.clientIp !== "unknown" && clientIp !== "unknown" && clientIp !== lease.clientIp) {
      throw new SoundCloudPlaybackError("SoundCloud playback lease IP mismatch");
    }

    return lease;
  }

  private pruneExpiredLeases(now = Date.now()) {
    for (const [token, lease] of this.leases) {
      if (lease.expiresAt <= now) {
        this.leases.delete(token);
      }
    }
  }
}
