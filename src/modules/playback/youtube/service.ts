import { runtimeConfig } from "../../../config";
import type { YouTubePreferredFormat } from "../../../config/youtube";
import { logger } from "../../../lib/logger";
import type { YtDlpExtractor } from "../../../providers/youtube/extractor";
import type { YouTubeAudioStreamOption, YouTubeQualityItag } from "../../../providers/youtube/types";
import { YouTubePlaybackError } from "../../../providers/youtube";
import { parseYouTubeQuality } from "../quality";
import type {
  PlaybackAudioMetadata,
  PlaybackAudioMetadataNotifier,
  PlaybackCacheStats,
  ProviderPlaybackLeaseService,
  ProviderPlaybackStats
} from "../core";

export type CreateYouTubePlaybackLeaseInput = {
  userId: number;
  clientIp: string;
  trackId: string;
  request?: { quality?: string };
};

export type YouTubePlaybackLeaseView = {
  provider: "youtube";
  token: string;
  trackId: string;
  manifestType: "FILE";
  manifestUrl: string;
  expiresAt: string;
  format: string;
  mimeType: string;

  audioOptions: YouTubeAudioStreamOption[];
};

type YouTubePlaybackLease = {
  token: string;
  userId: number;
  clientIp: string;
  videoId: string;
  format: YouTubePreferredFormat;
  streamUrl: string;
  httpHeaders: Record<string, string>;
  mimeType: string;
  codec: string;
  bitRateKbps?: number;
  audioOptions: YouTubeAudioStreamOption[];
  quality?: YouTubeQualityItag;
  expiresAt: number;
  createdAt: number;
  lastAccessedAt: number;
};

const LEASE_TTL_MS = 2 * 60 * 60 * 1000;
const HOP_BY_HOP = new Set(["connection", "keep-alive", "transfer-encoding", "content-encoding"]);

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

export class YouTubePlaybackLeaseService
  implements ProviderPlaybackLeaseService<CreateYouTubePlaybackLeaseInput, YouTubePlaybackLeaseView> {
  private readonly leases = new Map<string, YouTubePlaybackLease>();

  constructor(
    private readonly extractor: YtDlpExtractor,
    private readonly preferredFormat: YouTubePreferredFormat,
    private readonly audioMetadataNotifier?: PlaybackAudioMetadataNotifier
  ) {}

  async createTrackLease(input: CreateYouTubePlaybackLeaseInput): Promise<YouTubePlaybackLeaseView> {
    this.pruneExpiredLeases();
    const quality = parseYouTubeQuality(input.request?.quality);
    const extraction = await this.extractor.extract(input.trackId, this.preferredFormat, quality);

    const now = Date.now();
    const token = randomToken();
    const lease: YouTubePlaybackLease = {
      token,
      userId: input.userId,
      clientIp: input.clientIp,
      videoId: input.trackId,
      format: extraction.format,
      streamUrl: extraction.streamUrl,
      httpHeaders: extraction.httpHeaders,
      mimeType: extraction.mimeType,
      codec: extraction.acodec,
      bitRateKbps: extraction.bitrateKbps,
      audioOptions: extraction.audioOptions,
      quality,
      createdAt: now,
      lastAccessedAt: now,
      expiresAt: now + LEASE_TTL_MS
    };
    this.leases.set(token, lease);
    if (this.audioMetadataNotifier) {
      const audioMetadata = this.describeAudioMetadata(lease);
      setTimeout(() => this.audioMetadataNotifier?.({
        userId: lease.userId,
        provider: "youtube",
        leaseToken: lease.token,
        trackId: lease.videoId,
        metadata: audioMetadata
      }), 0);
    }

    const base = (runtimeConfig.publicBaseUrl ?? "").replace(/\/+$/, "");
    return {
      provider: "youtube",
      token,
      trackId: input.trackId,
      manifestType: "FILE",
      manifestUrl: `${base}/playback/youtube/leases/${token}/manifest`,
      expiresAt: new Date(lease.expiresAt).toISOString(),
      format: extraction.format,
      mimeType: extraction.mimeType,
      audioOptions: extraction.audioOptions
    };
  }

  async getManifestResponse(leaseToken: string, headers: Headers, requesterUserId: number): Promise<Response> {
    const lease = this.getLeaseOrThrow(leaseToken, headers, requesterUserId);
    lease.lastAccessedAt = Date.now();
    lease.expiresAt = Date.now() + LEASE_TTL_MS;

    const range = headers.get("range") ?? undefined;
    let upstream = await this.fetchUpstream(lease, range);

    if (upstream.status === 403 || upstream.status === 410) {
      logger.info("YouTube stream URL expired, re-extracting", { videoId: lease.videoId });
      const refreshed = await this.extractor.extract(lease.videoId, lease.format, lease.quality);
      lease.streamUrl = refreshed.streamUrl;
      lease.httpHeaders = refreshed.httpHeaders;
      lease.mimeType = refreshed.mimeType;
      lease.codec = refreshed.acodec;
      lease.bitRateKbps = refreshed.bitrateKbps;
      lease.audioOptions = refreshed.audioOptions;
      upstream = await this.fetchUpstream(lease, range);
    }

    if (!upstream.ok && upstream.status !== 206) {
      throw new YouTubePlaybackError(`Upstream YouTube fetch failed with status ${upstream.status}`);
    }

    const responseHeaders = new Headers();
    responseHeaders.set("content-type", lease.mimeType);
    responseHeaders.set("accept-ranges", "bytes");
    responseHeaders.set("cache-control", "private, no-store");
    this.setAudioMetadataHeaders(responseHeaders, this.describeAudioMetadata(lease));
    for (const header of ["content-length", "content-range"]) {
      const value = upstream.headers.get(header);
      if (value) {
        responseHeaders.set(header, value);
      }
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders
    });
  }

  async getContentResponse(): Promise<Response> {
    throw new YouTubePlaybackError("YouTube audio is served directly from the proxied manifest endpoint");
  }

  async getAudioMetadata(leaseToken: string, headers: Headers, requesterUserId: number): Promise<PlaybackAudioMetadata> {
    const lease = this.getLeaseOrThrow(leaseToken, headers, requesterUserId);
    return this.describeAudioMetadata(lease);
  }

  async getCacheStats(): Promise<PlaybackCacheStats> {
    return emptyCacheStats();
  }

  getPlaybackStats(): ProviderPlaybackStats {
    return {
      provider: "youtube",
      leases: this.leases.size,
      manifestCacheEntries: 0,
      warmingManifests: 0,
      reservedPlaybackAccounts: 0,
      accountQueueDepth: null
    };
  }

  private describeAudioMetadata(lease: YouTubePlaybackLease): PlaybackAudioMetadata {
    const bitRateKbps = lease.bitRateKbps;
    const codec = lease.codec || lease.format;
    return {
      state: "ready",
      codec,
      format: lease.format,
      quality: [codec.toUpperCase(), bitRateKbps ? `${bitRateKbps} kbps` : undefined].filter(Boolean).join(" "),
      bitRateKbps,
      source: "yt-dlp",
      probedAt: new Date(lease.createdAt).toISOString()
    };
  }

  private setAudioMetadataHeaders(headers: Headers, metadata: PlaybackAudioMetadata) {
    headers.set("x-audio-metadata-state", metadata.state);
    if (metadata.codec) headers.set("x-audio-codec", metadata.codec);
    if (metadata.format) headers.set("x-audio-format", metadata.format);
    if (metadata.quality) headers.set("x-audio-quality", metadata.quality);
    if (metadata.bitRateKbps) headers.set("x-audio-bitrate-kbps", String(metadata.bitRateKbps));
    if (metadata.source) headers.set("x-audio-metadata-source", metadata.source);
  }

  private fetchUpstream(lease: YouTubePlaybackLease, range: string | undefined) {
    const upstreamHeaders = new Headers();
    for (const [key, value] of Object.entries(lease.httpHeaders)) {
      if (!HOP_BY_HOP.has(key.toLowerCase())) {
        upstreamHeaders.set(key, value);
      }
    }
    if (range) {
      upstreamHeaders.set("range", range);
    }
    return fetch(lease.streamUrl, { headers: upstreamHeaders });
  }

  private getLeaseOrThrow(leaseToken: string, headers: Headers, requesterUserId: number) {
    this.pruneExpiredLeases();
    const lease = this.leases.get(leaseToken);
    if (!lease) {
      throw new YouTubePlaybackError("YouTube playback lease not found or expired");
    }
    if (lease.userId !== requesterUserId) {
      throw new YouTubePlaybackError("YouTube playback lease does not belong to the current user");
    }
    const clientIp = extractClientIp(headers);
    if (lease.clientIp !== "unknown" && clientIp !== "unknown" && clientIp !== lease.clientIp) {
      throw new YouTubePlaybackError("YouTube playback lease IP mismatch");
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
