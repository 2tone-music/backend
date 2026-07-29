import { runtimeConfig } from "../../../config";
import { logger } from "../../../lib/logger";
import {
  TidalPlaybackService,
  type ReservedPlaybackAccount,
  type TidalTrackManifestRequest
} from "../../../providers/tidal/playback";
import { fetchWithProxy } from "../../../providers/tidal/proxy-fetch";
import { PlaybackContentCache, type PlaybackAudioMetadata, type PlaybackAudioMetadataNotifier, type PlaybackCacheStats, type ProviderPlaybackLeaseService, type ProviderPlaybackStats } from "../core";
import {
  PlaybackContentNotFoundError,
  PlaybackLeaseForbiddenError,
  PlaybackLeaseIpMismatchError,
  PlaybackLeaseNotFoundError,
  PlaybackRangeNotSatisfiableError,
  PlaybackUnsupportedManifestError
} from "../core";
import type {
  TidalTrackManifestDocument,
  TidalTrackManifestFormat,
  TidalTrackManifestType,
  TidalTrackManifestUriScheme
} from "../../../providers/tidal/types";

type ManifestWarmState = "cold" | "warming" | "warm";
type VariantWarmState = "cold" | "warming" | "warm";

type ManifestReservation = {
  accountId: number;
  accountLabel: string;
  reservedAt: number;
};

type TidalPlaybackLease = {
  token: string;
  userId: number;
  clientIp: string;
  provider: "tidal";
  providerAccountId: number;
  providerAccountLabel: string;
  providerProxyUrl: string | null;
  manifestCacheKey: string;
  trackId: string;
  manifestType: TidalTrackManifestType;
  uriScheme: TidalTrackManifestUriScheme;
  usage: NonNullable<TidalTrackManifestRequest["usage"]>;
  formats: TidalTrackManifestFormat[];
  manifestMimeType: string;
  manifestBody: string;
  contentByToken: Map<string, string>;
  expiresAt: number;
  createdAt: number;
  lastAccessedAt: number;
  audioMetadata: PlaybackAudioMetadata;
};

type PreparedManifest = {
  key: string;
  providerAccountId: number;
  providerAccountLabel: string;
  providerProxyUrl: string | null;
  manifest: TidalTrackManifestDocument;
  manifestType: TidalTrackManifestType;
  loadedBody: string;
  loadedBaseUrl?: string;
  expiresAt: number;
  lastAccessedAt: number;
  warmState: ManifestWarmState;
  reservation: ManifestReservation | null;
  warmPromise: Promise<void> | null;
  variantWarmStates: Map<string, { state: VariantWarmState; warmStartedAt: number | null }>;
};

type HlsVariant = {
  url: string;
  codecs?: string;
  bandwidth?: number;
  averageBandwidth?: number;
};

export type CreateTidalPlaybackLeaseInput = {
  userId: number;
  clientIp: string;
  trackId: string;
  request?: TidalTrackManifestRequest;
};

export type TidalPlaybackLeaseView = {
  provider: "tidal";
  token: string;
  trackId: string;
  manifestType: TidalTrackManifestType;
  manifestUrl: string;
  expiresAt: string;
  previewReason?: string;
  trackPresentation?: string;
  formats?: string[];
};

const DEFAULT_PLAYBACK_FORMATS: TidalTrackManifestFormat[] = [
  "HEAACV1",
  "AACLC",
  "FLAC",
  "FLAC_HIRES",
  "EAC3_JOC"
];
const AUDIO_METADATA_PROBE_MAX_BYTES = 512 * 1024;

function randomToken(bytes = 24) {
  const buffer = new Uint8Array(bytes);
  crypto.getRandomValues(buffer);
  return Array.from(buffer, (value) => value.toString(16).padStart(2, "0")).join("");
}

function isLikelyAbsoluteUrl(value: string) {
  return /^https?:\/\//i.test(value);
}

function guessContentExtension(rawUrl: string, context: "segment" | "key" | "map") {
  try {
    const parsed = new URL(rawUrl);
    const fileName = parsed.pathname.split("/").pop() ?? "";
    const extension = fileName.includes(".") ? fileName.split(".").pop()?.toLowerCase() ?? "" : "";
    if (extension) {
      return extension;
    }
  } catch {
  }

  if (context === "map") return "mp4";
  if (context === "key") return "key";
  return "m4s";
}

function normalizeBaseUrl(value: string) {
  return value.endsWith("/") ? value.slice(0, -1) : value;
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

function decodeDataUri(uri: string) {
  const match = uri.match(/^data:([^;,]+)?(?:;charset=[^;,]+)?(;base64)?,(.*)$/i);
  if (!match) {
    throw new Error("Unsupported DATA manifest URI");
  }

  const mimeType = match[1] ?? "text/plain";
  const isBase64 = Boolean(match[2]);
  const payload = match[3] ?? "";
  const body = isBase64
    ? Buffer.from(payload, "base64").toString("utf8")
    : decodeURIComponent(payload);

  return {
    mimeType,
    body
  };
}

function buildManifestMimeType(manifestType: TidalTrackManifestType) {
  return manifestType === "HLS"
    ? "application/vnd.apple.mpegurl"
    : "application/dash+xml";
}

function parsePlaylistDurationMs(manifestBody: string) {
  let totalSeconds = 0;

  for (const line of manifestBody.split(/\r?\n/)) {
    const match = line.match(/^#EXTINF:([0-9]+(?:\.[0-9]+)?)/);
    if (!match) {
      continue;
    }

    totalSeconds += Number.parseFloat(match[1]);
  }

  return totalSeconds > 0 ? Math.ceil(totalSeconds * 1000) : null;
}

function buildManifestCacheKey(trackId: string, request: TidalTrackManifestRequest) {
  return JSON.stringify({
    provider: "tidal",
    trackId,
    manifestType: request.manifestType ?? "HLS",
    formats: request.formats ?? DEFAULT_PLAYBACK_FORMATS,
    uriScheme: request.uriScheme ?? "HTTPS",
    usage: request.usage ?? "PLAYBACK",
    adaptive: request.adaptive ?? true,
    shareCode: request.shareCode ?? null
  });
}

function collectManifestUrls(manifestBody: string, baseUrl: URL, limit = Number.POSITIVE_INFINITY) {
  const urls: string[] = [];

  for (const line of manifestBody.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    if (trimmed.startsWith("#EXT-X-KEY:") || trimmed.startsWith("#EXT-X-MAP:")) {
      const match = trimmed.match(/URI="([^"]+)"/);
      if (match?.[1]) {
        urls.push(new URL(match[1], baseUrl).toString());
      }
      continue;
    }

    if (trimmed.startsWith("#")) {
      continue;
    }

    urls.push(new URL(trimmed, baseUrl).toString());
    if (urls.length >= limit) {
      break;
    }
  }

  return urls;
}

function collectAudioProbeUrls(manifestBody: string, baseUrl: URL) {
  let firstSegmentUrl: string | null = null;

  for (const line of manifestBody.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    if (trimmed.startsWith("#EXT-X-MAP:")) {
      const match = trimmed.match(/URI="([^"]+)"/);
      if (match?.[1]) {
        return [new URL(match[1], baseUrl).toString()];
      }
      continue;
    }

    if (trimmed.startsWith("#")) {
      continue;
    }

    firstSegmentUrl ??= new URL(trimmed, baseUrl).toString();
  }

  return firstSegmentUrl ? [firstSegmentUrl] : [];
}

function parseHlsAttributeList(value: string) {
  const attributes = new Map<string, string>();
  let index = 0;

  while (index < value.length) {
    const keyStart = index;
    while (index < value.length && value[index] !== "=") index++;
    const key = value.slice(keyStart, index).trim();
    index++;

    let attributeValue = "";
    if (value[index] === "\"") {
      index++;
      const valueStart = index;
      while (index < value.length && value[index] !== "\"") index++;
      attributeValue = value.slice(valueStart, index);
      index++;
    } else {
      const valueStart = index;
      while (index < value.length && value[index] !== ",") index++;
      attributeValue = value.slice(valueStart, index).trim();
    }

    if (key) {
      attributes.set(key.toUpperCase(), attributeValue);
    }

    if (value[index] === ",") index++;
  }

  return attributes;
}

function collectHlsVariants(manifestBody: string, baseUrl: URL | undefined): HlsVariant[] {
  const variants: HlsVariant[] = [];
  let pendingAttributes: Map<string, string> | null = null;

  for (const line of manifestBody.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }

    if (trimmed.startsWith("#EXT-X-STREAM-INF:")) {
      pendingAttributes = parseHlsAttributeList(trimmed.slice("#EXT-X-STREAM-INF:".length));
      continue;
    }

    if (trimmed.startsWith("#")) {
      continue;
    }

    if (!pendingAttributes) {
      continue;
    }

    const url = isLikelyAbsoluteUrl(trimmed)
      ? trimmed
      : baseUrl
        ? new URL(trimmed, baseUrl).toString()
        : null;

    if (url) {
      variants.push({
        url,
        codecs: pendingAttributes.get("CODECS"),
        bandwidth: Number.parseInt(pendingAttributes.get("BANDWIDTH") ?? "", 10) || undefined,
        averageBandwidth: Number.parseInt(pendingAttributes.get("AVERAGE-BANDWIDTH") ?? "", 10) || undefined
      });
    }

    pendingAttributes = null;
  }

  return variants;
}

function isMediaPlaylistBody(manifestBody: string) {
  return parsePlaylistDurationMs(manifestBody) !== null;
}

function readAscii(bytes: Uint8Array, offset: number, length: number) {
  if (offset < 0 || offset + length > bytes.byteLength) {
    return "";
  }

  let value = "";
  for (let i = offset; i < offset + length; i++) {
    value += String.fromCharCode(bytes[i] ?? 0);
  }
  return value;
}

function readUInt24(bytes: Uint8Array, offset: number) {
  if (offset + 3 > bytes.byteLength) return null;
  return ((bytes[offset] ?? 0) << 16) | ((bytes[offset + 1] ?? 0) << 8) | (bytes[offset + 2] ?? 0);
}

function readUInt32(bytes: Uint8Array, offset: number) {
  if (offset + 4 > bytes.byteLength) return null;
  return (
    ((bytes[offset] ?? 0) * 0x1000000)
    + ((bytes[offset + 1] ?? 0) << 16)
    + ((bytes[offset + 2] ?? 0) << 8)
    + (bytes[offset + 3] ?? 0)
  );
}

function readUInt16(bytes: Uint8Array, offset: number) {
  if (offset + 2 > bytes.byteLength) return null;
  return ((bytes[offset] ?? 0) << 8) | (bytes[offset + 1] ?? 0);
}

function parseFlacStreamInfoPayload(payload: Uint8Array): PlaybackAudioMetadata | null {
  if (payload.byteLength < 18) {
    return null;
  }

  let packed = 0n;
  for (let i = 10; i < 18; i++) {
    packed = (packed << 8n) | BigInt(payload[i] ?? 0);
  }

  const sampleRateHz = Number((packed >> 44n) & 0xfffffn);
  const channels = Number((packed >> 41n) & 0x7n) + 1;
  const bitsPerSample = Number((packed >> 36n) & 0x1fn) + 1;

  if (!sampleRateHz || bitsPerSample <= 1) {
    return null;
  }

  return {
    state: "ready",
    codec: "flac",
    sampleRateHz,
    bitsPerSample,
    channels,
    source: "flac-streaminfo",
    probedAt: new Date().toISOString()
  };
}

function parseFlacMetadata(bytes: Uint8Array): PlaybackAudioMetadata | null {
  if (readAscii(bytes, 0, 4) === "fLaC") {
    let offset = 4;
    while (offset + 4 <= bytes.byteLength) {
      const blockType = (bytes[offset] ?? 0) & 0x7f;
      const length = readUInt24(bytes, offset + 1);
      if (length === null || offset + 4 + length > bytes.byteLength) {
        return null;
      }
      if (blockType === 0 && length >= 34) {
        return parseFlacStreamInfoPayload(bytes.slice(offset + 4, offset + 38));
      }
      offset += 4 + length;
    }
  }

  for (let offset = 0; offset + 38 <= bytes.byteLength; offset++) {
    const blockType = (bytes[offset] ?? 0) & 0x7f;
    const length = readUInt24(bytes, offset + 1);
    if (blockType !== 0 || length !== 34) {
      continue;
    }

    const metadata = parseFlacStreamInfoPayload(bytes.slice(offset + 4, offset + 38));
    if (metadata) {
      return metadata;
    }
  }

  return null;
}

function parseAdtsMetadata(bytes: Uint8Array): PlaybackAudioMetadata | null {
  const sampleRates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

  for (let offset = 0; offset + 7 <= bytes.byteLength; offset++) {
    const first = bytes[offset] ?? 0;
    const second = bytes[offset + 1] ?? 0;
    if (first !== 0xff || (second & 0xf0) !== 0xf0) {
      continue;
    }

    const frequencyIndex = ((bytes[offset + 2] ?? 0) & 0x3c) >> 2;
    const sampleRateHz = sampleRates[frequencyIndex];
    if (!sampleRateHz) {
      continue;
    }

    const channels = (((bytes[offset + 2] ?? 0) & 0x01) << 2) | (((bytes[offset + 3] ?? 0) & 0xc0) >> 6);
    return {
      state: "ready",
      codec: "aac",
      sampleRateHz,
      channels: channels || undefined,
      source: "adts",
      probedAt: new Date().toISOString()
    };
  }

  return null;
}

function parseMp4Metadata(bytes: Uint8Array): PlaybackAudioMetadata | null {
  const audioEntryTypes = new Set(["mp4a", "alac", "fLaC", "Opus", "ac-3", "ec-3"]);

  for (let offset = 0; offset + 36 <= bytes.byteLength; offset++) {
    const size = readUInt32(bytes, offset);
    const type = readAscii(bytes, offset + 4, 4);
    if (!size || size < 36 || offset + size > bytes.byteLength || !audioEntryTypes.has(type)) {
      continue;
    }

    const channels = readUInt16(bytes, offset + 24) ?? undefined;
    const bitsPerSample = readUInt16(bytes, offset + 26) ?? undefined;
    const sampleRateFixed = readUInt32(bytes, offset + 32);
    const sampleRateHz = sampleRateFixed ? Math.round(sampleRateFixed / 65536) : undefined;

    if (type === "fLaC") {
      const flac = parseFlacMetadata(bytes.slice(offset + 36, offset + size));
      if (flac) {
        return flac;
      }
    }

    if (!sampleRateHz) {
      continue;
    }

    return {
      state: "ready",
      codec: type,
      sampleRateHz,
      bitsPerSample: bitsPerSample && bitsPerSample > 1 ? bitsPerSample : undefined,
      channels: channels || undefined,
      source: "mp4-sample-entry",
      probedAt: new Date().toISOString()
    };
  }

  return null;
}

function parsePlaybackAudioMetadata(bytes: Uint8Array): PlaybackAudioMetadata | null {
  return parseFlacMetadata(bytes)
    ?? parseAdtsMetadata(bytes)
    ?? parseMp4Metadata(bytes);
}

function describeTidalFormat(format: TidalTrackManifestFormat | undefined): PlaybackAudioMetadata {
  switch (format) {
    case "HEAACV1":
      return {
        state: "ready",
        codec: "aac",
        format,
        quality: "AAC 96 kbps",
        bitRateKbps: 96
      };
    case "AACLC":
      return {
        state: "ready",
        codec: "aac",
        format,
        quality: "AAC 320 kbps",
        bitRateKbps: 320
      };
    case "FLAC":
      return {
        state: "ready",
        codec: "flac",
        format,
        quality: "FLAC Lossless"
      };
    case "FLAC_HIRES":
      return {
        state: "ready",
        codec: "flac",
        format,
        quality: "FLAC HiRes"
      };
    case "EAC3_JOC":
      return {
        state: "ready",
        codec: "eac3",
        format,
        quality: "Dolby Atmos"
      };
    default:
      return { state: "idle" };
  }
}

function mergeTidalAudioMetadata(format: TidalTrackManifestFormat | undefined, probed: PlaybackAudioMetadata | null): PlaybackAudioMetadata {
  const described = describeTidalFormat(format);
  if (!probed) return described.state === "idle" ? {
    state: "unavailable",
    message: "Audio metadata was not recognized in the first init/media segment"
  } : described;

  if (described.codec === "aac") {
    return {
      ...probed,
      codec: described.codec,
      format: described.format,
      quality: described.quality,
      bitRateKbps: described.bitRateKbps,
      sampleRateHz: undefined
    };
  }

  return {
    ...described,
    ...probed,
    format: described.format ?? probed.format,
    quality: described.quality ?? probed.quality,
    bitRateKbps: described.bitRateKbps ?? probed.bitRateKbps
  };
}

function inferTidalFormatFromVariant(variant: HlsVariant | undefined): TidalTrackManifestFormat | undefined {
  const codecs = variant?.codecs?.toLowerCase();
  if (codecs?.includes("flac")) return "FLAC";
  if (codecs?.includes("mp4a.40.5")) return "HEAACV1";
  if (codecs?.includes("mp4a.40.2")) return "AACLC";
  if (codecs?.includes("ec-3") || codecs?.includes("eac3")) return "EAC3_JOC";
  return undefined;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeTidalCacheUrl(url: string) {
  const parsed = new URL(url);
  parsed.search = "";
  parsed.hash = "";
  return `${parsed.origin}${parsed.pathname}`;
}

export class TidalPlaybackLeaseService
  implements ProviderPlaybackLeaseService<CreateTidalPlaybackLeaseInput, TidalPlaybackLeaseView> {
  private readonly leases = new Map<string, TidalPlaybackLease>();
  private readonly manifestCache = new Map<string, PreparedManifest>();
  private readonly leaseTtlMs = runtimeConfig.playbackLeaseTtlSeconds * 1000;
  private readonly leaseGraceMs = runtimeConfig.playbackLeaseGraceSeconds * 1000;
  private readonly manifestCacheTtlMs = runtimeConfig.playbackManifestCacheTtlSeconds * 1000;
  private readonly accountIdleMs = runtimeConfig.playbackAccountIdleSeconds * 1000;
  private readonly warmupJitterMinMs = runtimeConfig.playbackWarmupJitterMinMs;
  private readonly warmupJitterMaxMs = runtimeConfig.playbackWarmupJitterMaxMs;
  private readonly cache = new PlaybackContentCache(
    runtimeConfig.playbackCacheDir,
    runtimeConfig.playbackCacheMaxBytes
  );

  constructor(
    private readonly tidalPlayback: TidalPlaybackService,
    private readonly audioMetadataNotifier?: PlaybackAudioMetadataNotifier
  ) {}

  async createTrackLease(input: CreateTidalPlaybackLeaseInput): Promise<TidalPlaybackLeaseView> {
    const now = Date.now();
    this.pruneExpiredLeases(now);
    this.pruneExpiredManifestCache(now);

    const manifestRequest = {
      manifestType: input.request?.manifestType ?? "HLS",
      formats: input.request?.formats ?? DEFAULT_PLAYBACK_FORMATS,
      uriScheme: input.request?.uriScheme ?? "HTTPS",
      usage: input.request?.usage ?? "PLAYBACK",
      adaptive: input.request?.adaptive ?? true,
      shareCode: input.request?.shareCode
    } satisfies TidalTrackManifestRequest;

    const preparedManifest = await this.getPreparedManifest(input.trackId, manifestRequest);
    await this.ensureManifestReservation(preparedManifest, now);

    const token = randomToken();
    const contentByToken = new Map<string, string>();
    const attributes = preparedManifest.manifest.data.attributes ?? {};
    const formats = attributes.formats ?? manifestRequest.formats;
    const manifestMimeType = buildManifestMimeType(preparedManifest.manifestType);
    const manifestBody = preparedManifest.manifestType === "HLS"
      ? this.finalizeHlsManifestForLease(this.rewriteHlsManifest(
          token,
          preparedManifest.loadedBody,
          preparedManifest.loadedBaseUrl ? new URL(preparedManifest.loadedBaseUrl) : undefined,
          contentByToken
        ), manifestRequest.usage)
      : preparedManifest.loadedBody;

    const lease: TidalPlaybackLease = {
      token,
      userId: input.userId,
      clientIp: input.clientIp,
      provider: "tidal",
      providerAccountId: preparedManifest.providerAccountId,
      providerAccountLabel: preparedManifest.providerAccountLabel,
      providerProxyUrl: preparedManifest.providerProxyUrl,
      manifestCacheKey: preparedManifest.key,
      trackId: input.trackId,
      manifestType: preparedManifest.manifestType,
      uriScheme: manifestRequest.uriScheme,
      usage: manifestRequest.usage,
      formats,
      manifestMimeType,
      manifestBody,
      contentByToken,
      createdAt: now,
      lastAccessedAt: now,
      expiresAt: now + this.leaseTtlMs,
      audioMetadata: { state: "idle" }
    };

    this.leases.set(token, lease);

    logger.info("Playback lease created", {
      provider: lease.provider,
      providerAccountId: lease.providerAccountId,
      trackId: lease.trackId,
      manifestType: lease.manifestType,
      clientIp: lease.clientIp,
      warmState: preparedManifest.warmState
    });

    return {
      provider: "tidal",
      token: lease.token,
      trackId: lease.trackId,
      manifestType: lease.manifestType,
      manifestUrl: this.buildProxyPath(`/playback/tidal/leases/${lease.token}/manifest.m3u8`),
      expiresAt: new Date(lease.expiresAt).toISOString(),
      previewReason: attributes.previewReason,
      trackPresentation: attributes.trackPresentation,
      formats: attributes.formats
    };
  }

  async createWarmedTrackDownloadLease(input: CreateTidalPlaybackLeaseInput): Promise<TidalPlaybackLeaseView> {
    const lease = await this.createTrackLease(input);
    if (lease.trackPresentation === "PREVIEW") {
      return lease;
    }

    const internalLease = this.leases.get(lease.token);
    const manifestEntry = internalLease ? this.manifestCache.get(internalLease.manifestCacheKey) : null;
    if (!internalLease || !manifestEntry) {
      return lease;
    }

    await this.ensureManifestReservation(manifestEntry);
    logger.info("TIDAL download warmup started", {
      trackId: input.trackId,
      accountId: manifestEntry.providerAccountId,
      warmState: manifestEntry.warmState
    });
    await this.warmPreparedManifestForDownload(manifestEntry, internalLease);
    logger.info("TIDAL download warmup finished", {
      trackId: input.trackId,
      accountId: manifestEntry.providerAccountId,
      warmState: manifestEntry.warmState
    });
    return lease;
  }

  async getManifestResponse(leaseToken: string, headers: Headers, requesterUserId: number) {
    const lease = await this.getLeaseOrThrow(leaseToken, headers, requesterUserId);
    logger.debug("Playback manifest served", {
      trackId: lease.trackId,
      manifestType: lease.manifestType,
      leaseToken
    });

    return new Response(lease.manifestBody, {
      status: 200,
      headers: {
        "content-type": lease.manifestMimeType,
        "cache-control": "private, max-age=30"
      }
    });
  }

  async getContentResponse(leaseToken: string, contentToken: string, headers: Headers, requesterUserId: number) {
    const lease = await this.getLeaseOrThrow(leaseToken, headers, requesterUserId);
    const upstreamUrl = lease.contentByToken.get(contentToken);

    if (!upstreamUrl) {
      throw new PlaybackContentNotFoundError();
    }

    const stableCacheKey = this.buildStableCacheKey(lease.trackId, upstreamUrl);
    const cached = await this.cache.getOrFetch(
      upstreamUrl,
      (url) => fetchWithProxy(url, {}, lease.providerProxyUrl),
      stableCacheKey
    );
    logger.debug("Playback content resolved", {
      trackId: lease.trackId,
      leaseToken,
      contentToken,
      fromCache: cached.fromCache,
      contentType: cached.headers.contentType
    });

    const responseHeaders = new Headers();
    const contentType = cached.headers.contentType;
    const cacheControl = cached.headers.cacheControl;
    const acceptRanges = cached.headers.acceptRanges;
    const contentLength = cached.headers.contentLength;

    if (this.isHlsPlaylist(contentType, upstreamUrl)) {
      const manifestBody = new TextDecoder().decode(cached.body);
      const rewritten = this.finalizeHlsManifestForLease(this.rewriteHlsManifest(
        leaseToken,
        manifestBody,
        new URL(upstreamUrl),
        lease.contentByToken
      ), lease.usage);
      this.extendLeaseFromPlaylist(lease, manifestBody);
      const manifestEntry = this.manifestCache.get(lease.manifestCacheKey);
      if (manifestEntry && isMediaPlaylistBody(manifestBody)) {
        await this.ensureManifestReservation(manifestEntry);
        this.startAudioMetadataProbe(lease, manifestEntry, manifestBody, new URL(upstreamUrl));
        this.startVariantWarmup(manifestEntry, manifestBody, new URL(upstreamUrl));
      } else if (isMediaPlaylistBody(manifestBody)) {
        logger.debug("Playback media playlist requested without manifest cache entry", {
          trackId: lease.trackId,
          upstreamUrl
        });
      }
      logger.debug("Playback nested manifest served", {
        trackId: lease.trackId,
        leaseToken,
        contentToken,
        fromCache: cached.fromCache
      });

      responseHeaders.set("content-type", contentType ?? "application/vnd.apple.mpegurl");
      responseHeaders.set("cache-control", cacheControl ?? "private, max-age=30");
      this.setAudioMetadataHeaders(responseHeaders, lease.audioMetadata);

      return new Response(rewritten, {
        status: 200,
        headers: responseHeaders
      });
    }

    if (contentType) responseHeaders.set("content-type", contentType);
    if (cacheControl) responseHeaders.set("cache-control", cacheControl);
    if (acceptRanges) responseHeaders.set("accept-ranges", acceptRanges);

    const range = headers.get("range");
    if (range) {
      const partial = this.buildRangeResponse(range, cached.body, responseHeaders);
      if (partial) {
        return partial;
      }
    }

    if (contentLength !== null) responseHeaders.set("content-length", String(contentLength));

    return new Response(Buffer.from(cached.body), {
      status: 200,
      headers: responseHeaders
    });
  }

  async getAudioMetadata(leaseToken: string, headers: Headers, requesterUserId: number): Promise<PlaybackAudioMetadata> {
    const lease = await this.getLeaseOrThrow(leaseToken, headers, requesterUserId);
    return lease.audioMetadata;
  }

  async getCacheStats(): Promise<PlaybackCacheStats> {
    return this.cache.getStats();
  }

  getPlaybackStats(): ProviderPlaybackStats {
    return {
      provider: "tidal",
      leases: this.leases.size,
      manifestCacheEntries: this.manifestCache.size,
      warmingManifests: [...this.manifestCache.values()].filter((entry) => entry.warmState === "warming").length,
      reservedPlaybackAccounts: [...this.manifestCache.values()].filter((entry) => entry.reservation).length,
      accountQueueDepth: this.tidalPlayback.getAccountQueueDepth()
    };
  }

  private setAudioMetadataHeaders(headers: Headers, metadata: PlaybackAudioMetadata) {
    headers.set("x-audio-metadata-state", metadata.state);
    if (metadata.codec) headers.set("x-audio-codec", metadata.codec);
    if (metadata.format) headers.set("x-audio-format", metadata.format);
    if (metadata.quality) headers.set("x-audio-quality", metadata.quality);
    if (metadata.bitRateKbps) headers.set("x-audio-bitrate-kbps", String(metadata.bitRateKbps));
    if (metadata.sampleRateHz) headers.set("x-audio-sample-rate-hz", String(metadata.sampleRateHz));
    if (metadata.bitsPerSample) headers.set("x-audio-bits-per-sample", String(metadata.bitsPerSample));
    if (metadata.channels) headers.set("x-audio-channels", String(metadata.channels));
    if (metadata.source) headers.set("x-audio-metadata-source", metadata.source);
  }

  private startAudioMetadataProbe(
    lease: TidalPlaybackLease,
    entry: PreparedManifest,
    manifestBody: string,
    variantUrl: URL
  ) {
    if (lease.audioMetadata.state === "probing" || lease.audioMetadata.state === "ready") {
      return;
    }

    const urls = collectAudioProbeUrls(manifestBody, variantUrl);
    const probeUrl = urls[0];
    if (!probeUrl) {
      this.updateAudioMetadata(lease, {
        state: "unavailable",
        message: "Variant playlist did not contain an audio init segment or media segment"
      });
      return;
    }

    lease.audioMetadata = { state: "probing" };
    const selectedFormat = this.getSelectedVariantFormat(lease, entry, variantUrl);

    void (async () => {
      try {
        const cached = await this.cache.getOrFetch(
          probeUrl,
          (contentUrl) => fetchWithProxy(contentUrl, {}, entry.providerProxyUrl),
          this.buildStableCacheKey(entry.manifest.data.id, probeUrl)
        );
        const probeBody = cached.body.byteLength > AUDIO_METADATA_PROBE_MAX_BYTES
          ? cached.body.slice(0, AUDIO_METADATA_PROBE_MAX_BYTES)
          : cached.body;
        const metadata = mergeTidalAudioMetadata(selectedFormat, parsePlaybackAudioMetadata(probeBody));
        this.updateAudioMetadata(lease, metadata);
        logger.debug("Playback audio metadata probe finished", {
          trackId: lease.trackId,
          selectedFormat,
          state: lease.audioMetadata.state,
          codec: lease.audioMetadata.codec,
          sampleRateHz: lease.audioMetadata.sampleRateHz,
          bitsPerSample: lease.audioMetadata.bitsPerSample,
          fromCache: cached.fromCache
        });
      } catch (error) {
        this.updateAudioMetadata(lease, {
          state: "unavailable",
          message: error instanceof Error ? error.message : String(error)
        });
        logger.debug("Playback audio metadata probe failed", {
          trackId: lease.trackId,
          message: lease.audioMetadata.message
        });
      }
    })();
  }

  private getSelectedVariantFormat(
    lease: TidalPlaybackLease,
    entry: PreparedManifest,
    variantUrl: URL
  ): TidalTrackManifestFormat | undefined {
    if (isMediaPlaylistBody(entry.loadedBody)) {
      return lease.formats.length === 1 ? lease.formats[0] : undefined;
    }

    const baseUrl = entry.loadedBaseUrl ? new URL(entry.loadedBaseUrl) : undefined;
    const selectedUrl = variantUrl.toString();
    const selectedCacheUrl = normalizeTidalCacheUrl(selectedUrl);
    const variant = collectHlsVariants(entry.loadedBody, baseUrl).find((candidate) => (
      candidate.url === selectedUrl || normalizeTidalCacheUrl(candidate.url) === selectedCacheUrl
    ));
    const inferred = inferTidalFormatFromVariant(variant);

    if (inferred && lease.formats.includes(inferred)) {
      return inferred;
    }

    return lease.formats.length === 1 ? lease.formats[0] : inferred;
  }

  private updateAudioMetadata(lease: TidalPlaybackLease, metadata: PlaybackAudioMetadata) {
    lease.audioMetadata = metadata;
    this.audioMetadataNotifier?.({
      userId: lease.userId,
      provider: lease.provider,
      leaseToken: lease.token,
      trackId: lease.trackId,
      metadata
    });
  }

  private async getLeaseOrThrow(leaseToken: string, headers: Headers, requesterUserId: number) {
    const now = Date.now();
    this.pruneExpiredLeases(now);
    this.pruneExpiredManifestCache(now);

    const lease = this.leases.get(leaseToken);
    if (!lease) {
      throw new PlaybackLeaseNotFoundError();
    }

    if (lease.userId !== requesterUserId) {
      throw new PlaybackLeaseForbiddenError();
    }

    const clientIp = extractClientIp(headers);
    if (lease.clientIp !== "unknown" && clientIp !== "unknown" && clientIp !== lease.clientIp) {
      throw new PlaybackLeaseIpMismatchError();
    }

    lease.expiresAt = now + this.leaseTtlMs;
    lease.lastAccessedAt = now;
    logger.debug("Playback lease accessed", {
      trackId: lease.trackId,
      leaseToken,
      userId: lease.userId,
      clientIp: lease.clientIp
    });

    const manifestEntry = this.manifestCache.get(lease.manifestCacheKey);
    if (manifestEntry) {
      manifestEntry.lastAccessedAt = now;
      await this.ensureManifestReservation(manifestEntry, now);
    }

    this.syncManifestReservations(now);

    return lease;
  }

  private buildRangeResponse(rangeHeader: string, body: Uint8Array, headers: Headers) {
    const match = rangeHeader.match(/^bytes=(\d*)-(\d*)$/i);
    if (!match) {
      return new Response(null, {
        status: 416,
        headers: {
          "content-range": `bytes */${body.byteLength}`
        }
      });
    }

    const start = match[1] === "" ? undefined : Number.parseInt(match[1], 10);
    const end = match[2] === "" ? undefined : Number.parseInt(match[2], 10);

    if (
      (start !== undefined && !Number.isFinite(start))
      || (end !== undefined && !Number.isFinite(end))
    ) {
      return new Response(null, {
        status: 416,
        headers: {
          "content-range": `bytes */${body.byteLength}`
        }
      });
    }

    const resolvedStart = start ?? Math.max(body.byteLength - (end ?? 0), 0);
    const resolvedEnd = end ?? (body.byteLength - 1);

    if (resolvedStart < 0 || resolvedStart >= body.byteLength || resolvedEnd < resolvedStart) {
      throw new PlaybackRangeNotSatisfiableError(body.byteLength);
    }

    const partialBody = body.slice(resolvedStart, Math.min(resolvedEnd + 1, body.byteLength));
    headers.set("content-length", String(partialBody.byteLength));
    headers.set("content-range", `bytes ${resolvedStart}-${resolvedStart + partialBody.byteLength - 1}/${body.byteLength}`);

    return new Response(Buffer.from(partialBody), {
      status: 206,
      headers
    });
  }

  private pruneExpiredLeases(now = Date.now()) {
    let removed = false;

    for (const [token, lease] of this.leases) {
      if (lease.expiresAt > now) {
        continue;
      }

      this.leases.delete(token);
      removed = true;
    }

    if (removed) {
      this.syncManifestReservations(now);
    }
  }

  private pruneExpiredManifestCache(now = Date.now()) {
    for (const [key, entry] of this.manifestCache) {
      if (entry.expiresAt > now) {
        continue;
      }

      const latestLeaseActivity = this.getLatestLeaseActivityForManifest(key, now);
      if (latestLeaseActivity !== null || entry.reservation || entry.warmPromise) {
        entry.expiresAt = now + this.manifestCacheTtlMs;
        continue;
      }

      this.releaseManifestReservation(entry, "expired");
      this.manifestCache.delete(key);
    }
  }

  private async loadManifestBody(uri: string, proxyUrl: string | null) {
    if (uri.startsWith("data:")) {
      return {
        body: decodeDataUri(uri).body,
        baseUrl: undefined
      };
    }

    const response = await fetchWithProxy(uri, {}, proxyUrl);
    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to fetch manifest body: ${response.status} ${response.statusText} - ${text}`);
    }

    return {
      body: await response.text(),
      baseUrl: new URL(uri)
    };
  }

  private async getPreparedManifest(trackId: string, manifestRequest: TidalTrackManifestRequest) {
    const key = buildManifestCacheKey(trackId, manifestRequest);
    const cached = this.manifestCache.get(key);

    if (cached && cached.expiresAt > Date.now()) {
      cached.lastAccessedAt = Date.now();
      logger.debug("Playback manifest cache hit", {
        trackId,
        manifestType: cached.manifestType,
        warmState: cached.warmState
      });
      return cached;
    }

    logger.debug("Playback manifest cache miss", {
      trackId,
      manifestType: manifestRequest.manifestType ?? "HLS"
    });

    let reservedAccount: ReservedPlaybackAccount | null = null;

    try {
      reservedAccount = await this.tidalPlayback.reserveAccountSlot();
      const { providerAccountId, providerAccountLabel, providerProxyUrl, manifest } =
        await this.tidalPlayback.getTrackManifestForAccount(trackId, manifestRequest, reservedAccount.accountId);

      const attributes = manifest.data.attributes ?? {};
      const uri = attributes.uri;

      if (!uri) {
        throw new Error("TIDAL track manifest did not contain a URI");
      }

      const loadedManifest = await this.loadManifestBody(uri, providerProxyUrl);
      const prepared: PreparedManifest = {
        key,
        providerAccountId,
        providerAccountLabel,
        providerProxyUrl,
        manifest,
        manifestType: manifestRequest.manifestType ?? "HLS",
        loadedBody: loadedManifest.body,
        loadedBaseUrl: loadedManifest.baseUrl?.toString(),
        expiresAt: Date.now() + this.manifestCacheTtlMs,
        lastAccessedAt: Date.now(),
        warmState: "cold",
        reservation: {
          accountId: reservedAccount.accountId,
          accountLabel: providerAccountLabel,
          reservedAt: Date.now()
        },
        warmPromise: null,
        variantWarmStates: new Map()
      };

      this.manifestCache.set(key, prepared);
      return prepared;
    } catch (error) {
      if (reservedAccount) {
        this.tidalPlayback.releaseReservedAccount(reservedAccount.accountId);
      }

      throw error;
    }
  }

  private rewriteHlsManifest(
    leaseToken: string,
    manifestBody: string,
    baseUrl: URL | undefined,
    contentByToken: Map<string, string>
  ) {
    const lines = manifestBody.split(/\r?\n/);

    return lines.map((line) => {
      const trimmed = line.trim();
      if (!trimmed) {
        return line;
      }

      if (trimmed.startsWith("#EXT-X-KEY:") || trimmed.startsWith("#EXT-X-MAP:")) {
        return line.replace(/URI="([^"]+)"/g, (_match, rawUrl) => {
          const absoluteUrl = this.resolveManifestUrl(rawUrl, baseUrl);
          const contentToken = this.registerContentToken(contentByToken, absoluteUrl);
          const context = trimmed.startsWith("#EXT-X-MAP:") ? "map" : "key";
          const ext = guessContentExtension(absoluteUrl, context);
          return `URI="${this.buildProxyPath(`/playback/tidal/leases/${leaseToken}/content/${contentToken}.${ext}`)}"`;
        });
      }

      if (trimmed.startsWith("#")) {
        return line;
      }

      const absoluteUrl = this.resolveManifestUrl(trimmed, baseUrl);
      const contentToken = this.registerContentToken(contentByToken, absoluteUrl);
      const ext = guessContentExtension(absoluteUrl, "segment");
      return this.buildProxyPath(`/playback/tidal/leases/${leaseToken}/content/${contentToken}.${ext}`);
    }).join("\n");
  }

  private finalizeHlsManifestForLease(manifestBody: string, usage: NonNullable<TidalTrackManifestRequest["usage"]>) {
    if (usage !== "DOWNLOAD" || !isMediaPlaylistBody(manifestBody) || manifestBody.includes("#EXT-X-ENDLIST")) {
      return manifestBody;
    }

    return `${manifestBody.replace(/\s+$/g, "")}\n#EXT-X-ENDLIST\n`;
  }

  private isHlsPlaylist(contentType: string | null, upstreamUrl: string) {
    if (contentType) {
      const lowered = contentType.toLowerCase();
      if (lowered.includes("mpegurl") || lowered.includes("vnd.apple.mpegurl")) {
        return true;
      }
    }

    return upstreamUrl.toLowerCase().includes(".m3u8");
  }

  private resolveManifestUrl(rawUrl: string, baseUrl: URL | undefined) {
    if (isLikelyAbsoluteUrl(rawUrl)) {
      return rawUrl;
    }

    if (!baseUrl) {
      throw new PlaybackUnsupportedManifestError();
    }

    return new URL(rawUrl, baseUrl).toString();
  }

  private registerContentToken(contentByToken: Map<string, string>, absoluteUrl: string) {
    for (const [token, url] of contentByToken) {
      if (url === absoluteUrl) {
        return token;
      }
    }

    const token = randomToken(12);
    contentByToken.set(token, absoluteUrl);
    return token;
  }

  private async warmPreparedManifestForDownload(entry: PreparedManifest, lease: TidalPlaybackLease) {
    if (entry.manifestType !== "HLS") {
      return;
    }

    if (isMediaPlaylistBody(entry.loadedBody)) {
      if (!entry.loadedBaseUrl) {
        logger.warn("TIDAL download warmup skipped media playlist without base URL", {
          trackId: entry.manifest.data.id
        });
        return;
      }
      const baseUrl = new URL(entry.loadedBaseUrl);
      this.startVariantWarmup(entry, entry.loadedBody, baseUrl);
      if (entry.warmPromise) {
        await entry.warmPromise;
      }
      return;
    }

    const masterBaseUrl = entry.loadedBaseUrl ? new URL(entry.loadedBaseUrl) : undefined;
    if (!masterBaseUrl) {
      logger.warn("TIDAL download warmup skipped master playlist without base URL", {
        trackId: entry.manifest.data.id
      });
      return;
    }

    const variantUrl = collectManifestUrls(entry.loadedBody, masterBaseUrl, 1)[0];
    if (!variantUrl) {
      logger.warn("TIDAL download warmup skipped master playlist without variants", {
        trackId: entry.manifest.data.id
      });
      return;
    }

    const cached = await this.cache.getOrFetch(
      variantUrl,
      (contentUrl) => fetchWithProxy(contentUrl, {}, entry.providerProxyUrl),
      this.buildStableCacheKey(entry.manifest.data.id, variantUrl)
    );
    const variantBody = new TextDecoder().decode(cached.body);
    logger.info("TIDAL download variant playlist selected", {
      trackId: entry.manifest.data.id,
      segmentCount: collectManifestUrls(variantBody, new URL(variantUrl)).length,
      variantPlaylistFromCache: cached.fromCache
    });
    this.extendLeaseFromPlaylist(lease, variantBody);
    this.startVariantWarmup(entry, variantBody, new URL(variantUrl));
    if (entry.warmPromise) {
      await entry.warmPromise;
    }
  }

  private buildProxyPath(path: string) {
    const publicBaseUrl = runtimeConfig.publicBaseUrl;
    if (!publicBaseUrl) {
      throw new Error("PUBLIC_BASE_URL is required for absolute playback manifest URLs");
    }

    return `${normalizeBaseUrl(publicBaseUrl)}${path}`;
  }

  private buildStableCacheKey(trackId: string, upstreamUrl: string) {
    return `tidal:${trackId}:${normalizeTidalCacheUrl(upstreamUrl)}`;
  }

  private extendLeaseFromPlaylist(lease: TidalPlaybackLease, manifestBody: string) {
    const playlistDurationMs = parsePlaylistDurationMs(manifestBody);
    if (!playlistDurationMs) {
      return;
    }

    const previousExpiry = lease.expiresAt;
    lease.expiresAt = Math.max(
      lease.expiresAt,
      Date.now() + playlistDurationMs + this.leaseGraceMs
    );
    logger.debug("Playback lease extended from playlist", {
      trackId: lease.trackId,
      previousExpiresAt: new Date(previousExpiry).toISOString(),
      nextExpiresAt: new Date(lease.expiresAt).toISOString(),
      playlistDurationMs
    });
  }

  private async ensureManifestReservation(entry: PreparedManifest, now = Date.now()) {
    entry.lastAccessedAt = now;
    entry.expiresAt = Math.max(entry.expiresAt, now + this.manifestCacheTtlMs);

    if (entry.warmState === "warm" || entry.reservation) {
      return;
    }

    const reserved = await this.tidalPlayback.reserveAccountSlot(entry.providerAccountId);
    entry.reservation = {
      accountId: reserved.accountId,
      accountLabel: reserved.accountLabel,
      reservedAt: now
    };

    logger.info("Playback manifest reservation acquired", {
      trackId: entry.manifest.data.id,
      accountId: reserved.accountId,
      warmState: entry.warmState
    });
  }

  private releaseManifestReservation(entry: PreparedManifest, reason: "warm" | "idle" | "expired") {
    if (!entry.reservation) {
      return;
    }

    this.tidalPlayback.releaseReservedAccount(entry.reservation.accountId);
    logger.info("Playback manifest reservation released", {
      trackId: entry.manifest.data.id,
      accountId: entry.reservation.accountId,
      reason
    });
    entry.reservation = null;
  }

  private startVariantWarmup(entry: PreparedManifest, manifestBody: string, variantUrl: URL) {
    const variantKey = variantUrl.toString();
    const current = entry.variantWarmStates.get(variantKey);
    if (current?.state === "warming" || current?.state === "warm") {
      logger.debug("Playback variant warmup skipped", {
        trackId: entry.manifest.data.id,
        state: current.state
      });
      return;
    }

    entry.variantWarmStates.set(variantKey, {
      state: "warming",
      warmStartedAt: Date.now()
    });
    entry.warmState = "warming";

    logger.info("Playback variant selected", {
      trackId: entry.manifest.data.id,
      accountId: entry.providerAccountId
    });
    logger.debug("Playback variant warmup queued", {
      trackId: entry.manifest.data.id
    });

    const base = entry.warmPromise ?? Promise.resolve();
    const next = base
      .catch(() => undefined)
      .then(async () => {
        logger.debug("Playback variant warmup start", {
          trackId: entry.manifest.data.id
        });
        await this.warmVariantPlaylistSequential(entry, manifestBody, variantUrl);
        const state = entry.variantWarmStates.get(variantKey);
        const warmDurationMs = state?.warmStartedAt ? Date.now() - state.warmStartedAt : undefined;
        entry.variantWarmStates.set(variantKey, {
          state: "warm",
          warmStartedAt: null
        });
        logger.info("Playback variant warmed", {
          trackId: entry.manifest.data.id,
          accountId: entry.providerAccountId,
          warmDurationMs
        });
      })
      .catch((error) => {
        entry.variantWarmStates.set(variantKey, {
          state: "cold",
          warmStartedAt: null
        });
        logger.warn("Playback variant warmup failed", {
          trackId: entry.manifest.data.id,
          accountId: entry.providerAccountId,
          message: error instanceof Error ? error.message : String(error)
        });
      })
      .finally(() => {
        const hasActiveWarmups = [...entry.variantWarmStates.values()].some((state) => state.state === "warming");
        const hasWarmVariants = [...entry.variantWarmStates.values()].some((state) => state.state === "warm");
        entry.warmState = hasActiveWarmups ? "warming" : hasWarmVariants ? "warm" : "cold";
        entry.expiresAt = Math.max(entry.expiresAt, Date.now() + this.manifestCacheTtlMs);
        if (!hasActiveWarmups && hasWarmVariants) {
          logger.info("Playback manifest warmed", {
            trackId: entry.manifest.data.id,
            accountId: entry.providerAccountId,
            warmedVariants: [...entry.variantWarmStates.values()].filter((state) => state.state === "warm").length
          });
          this.releaseManifestReservation(entry, "warm");
        }
        if (entry.warmPromise === next) {
          entry.warmPromise = null;
        }
        this.syncManifestReservations();
      });

    entry.warmPromise = next;
  }

  private async warmVariantPlaylistSequential(
    entry: PreparedManifest,
    manifestBody: string,
    variantUrl: URL
  ) {
    const urls = collectManifestUrls(manifestBody, variantUrl);
    logger.debug("Playback variant warmup step", {
      trackId: entry.manifest.data.id,
      urlCount: urls.length
    });

    for (const url of urls) {
      await this.cache.getOrFetch(
        url,
        (contentUrl) => fetchWithProxy(contentUrl, {}, entry.providerProxyUrl),
        this.buildStableCacheKey(entry.manifest.data.id, url)
      );
      await this.waitWarmupJitter();
    }
  }

  private async waitWarmupJitter() {
    const min = this.warmupJitterMinMs;
    const max = Math.max(this.warmupJitterMaxMs, min);
    if (max <= 0) {
      return;
    }

    const jitter = min === max
      ? min
      : Math.floor(Math.random() * (max - min + 1)) + min;

    await sleep(jitter);
  }

  private syncManifestReservations(now = Date.now()) {
    for (const entry of this.manifestCache.values()) {
      if (!entry.reservation || entry.warmState === "warm") {
        continue;
      }

      const latestLeaseActivity = this.getLatestLeaseActivityForManifest(entry.key, now);
      if (latestLeaseActivity === null || now - latestLeaseActivity > this.accountIdleMs) {
        this.releaseManifestReservation(entry, "idle");
      }
    }
  }

  private getLatestLeaseActivityForManifest(manifestCacheKey: string, now: number) {
    let latest: number | null = null;

    for (const lease of this.leases.values()) {
      if (lease.manifestCacheKey !== manifestCacheKey || lease.expiresAt <= now) {
        continue;
      }

      latest = latest === null ? lease.lastAccessedAt : Math.max(latest, lease.lastAccessedAt);
    }

    return latest;
  }
}
