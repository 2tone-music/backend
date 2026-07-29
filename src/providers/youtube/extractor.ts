import type { YouTubeConfig } from "../../config/youtube";
import { logger } from "../../lib/logger";
import { YouTubeExtractionError } from "./errors";
import type { YouTubeAudioFormat, YouTubeAudioStreamOption, YouTubeExtraction, YouTubeQualityItag } from "./types";

const FORMAT_SELECTORS: Record<YouTubeAudioFormat, string> = {

  opus: "bestaudio[acodec=opus]/bestaudio",
  m4a: "bestaudio[ext=m4a]/bestaudio"
};

const ITAG_SELECTORS: Record<YouTubeQualityItag, string> = {
  "251": "251/bestaudio[acodec=opus]/bestaudio",
  "140": "140/bestaudio[ext=m4a]/bestaudio",
  "250": "250/249/bestaudio[acodec=opus]/bestaudio",
  "249": "249/250/bestaudio[acodec=opus]/bestaudio"
};

const MIME_BY_FORMAT: Record<YouTubeAudioFormat, string> = {
  opus: "audio/webm",
  m4a: "audio/mp4"
};

type CacheEntry = {
  extraction: YouTubeExtraction;
  expiresAtMs: number;
};

type YtDlpFormat = {
  format_id?: string;
  url?: string;
  http_headers?: Record<string, string>;
  ext?: string;
  acodec?: string;
  vcodec?: string;
  abr?: number;
  tbr?: number;
  asr?: number;
  filesize?: number;
  filesize_approx?: number;
};

type YtDlpInfo = YtDlpFormat & {
  title?: string;
  track?: string;
  album?: string;
  artist?: string;
  artists?: string[];
  creator?: string;
  uploader?: string;
  channel_id?: string;
  uploader_id?: string;
  duration?: number;
  thumbnail?: string;
  formats?: YtDlpFormat[];
  requested_downloads?: YtDlpFormat[];
};

function bitrateFromFormat(format: YtDlpFormat, durationSeconds: number | undefined): number | undefined {
  const advertised = format.abr ?? format.tbr;
  if (advertised && advertised > 0) {
    return Math.round(advertised);
  }
  const filesize = format.filesize ?? format.filesize_approx;
  if (filesize && durationSeconds && durationSeconds > 0) {
    return Math.round((filesize * 8) / (durationSeconds * 1000));
  }
  return undefined;
}

export function listAudioOptions(info: YtDlpInfo): YouTubeAudioStreamOption[] {
  const formats = info.formats ?? [];
  return formats
    .filter((format) =>
      (!format.vcodec || format.vcodec === "none")
      && Boolean(format.acodec)
      && format.acodec !== "none"
      && Boolean(format.format_id))
    .map((format): YouTubeAudioStreamOption => ({
      itag: format.format_id as string,
      codec: normalizeAudioCodec(format.acodec as string),
      container: format.ext ?? "",
      bitrateKbps: bitrateFromFormat(format, info.duration),
      sampleRateHz: format.asr,
      filesize: format.filesize ?? format.filesize_approx
    }))
    .sort((a, b) => (b.bitrateKbps ?? 0) - (a.bitrateKbps ?? 0));
}

export function resolveBitrateKbps(
  selected: YtDlpFormat,
  info: YtDlpInfo,
  options: YouTubeAudioStreamOption[]
): number | undefined {
  return (
    bitrateFromFormat(selected, info.duration)
    ?? (selected !== info ? bitrateFromFormat(info, info.duration) : undefined)
    ?? options.find((option) => option.itag === selected.format_id)?.bitrateKbps
  );
}

export function normalizeAudioCodec(acodec: string): string {
  const lower = acodec.toLowerCase();
  return lower.startsWith("mp4a") ? "aac" : lower;
}

function mimeTypeForExt(ext: string | undefined, fallbackFormat: YouTubeAudioFormat): string {
  if (ext === "webm" || ext === "opus") return "audio/webm";
  if (ext === "m4a" || ext === "mp4") return "audio/mp4";
  return MIME_BY_FORMAT[fallbackFormat];
}

function parseExpiryMs(url: string, fallbackTtlSeconds: number): number {
  try {
    const expire = new URL(url).searchParams.get("expire");
    const epoch = expire ? Number.parseInt(expire, 10) : NaN;
    if (Number.isFinite(epoch) && epoch > 0) {

      return (epoch - 60) * 1000;
    }
  } catch {

  }
  return Date.now() + fallbackTtlSeconds * 1000;
}

function splitArtists(info: YtDlpInfo): string[] {
  if (Array.isArray(info.artists) && info.artists.length > 0) {
    return info.artists.filter((value): value is string => Boolean(value));
  }
  const raw = info.artist ?? info.creator ?? info.uploader ?? "";
  return raw
    .split(/,|&|·|feat\.|ft\./i)
    .map((value) => value.trim())
    .filter(Boolean);
}

export class YtDlpExtractor {
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly config: YouTubeConfig) {}

  async extract(videoId: string, format: YouTubeAudioFormat, quality?: YouTubeQualityItag): Promise<YouTubeExtraction> {
    const cacheKey = `${videoId}:${format}:${quality ?? "auto"}`;
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAtMs > Date.now()) {
      return cached.extraction;
    }

    const info = await this.runYtDlp(videoId, quality ? ITAG_SELECTORS[quality] : FORMAT_SELECTORS[format]);
    const selected = info.requested_downloads?.[0] ?? info;
    const streamUrl = selected.url ?? info.url;
    if (!streamUrl) {
      throw new YouTubeExtractionError(`yt-dlp did not return an audio URL for ${videoId}`);
    }

    const expiresAtMs = parseExpiryMs(streamUrl, this.config.extractionCacheTtlSeconds);
    const audioOptions = listAudioOptions(info);
    const ext = selected.ext ?? info.ext ?? (format === "opus" ? "webm" : "m4a");
    const extraction: YouTubeExtraction = {
      videoId,
      title: info.track ?? info.title ?? videoId,
      artists: splitArtists(info),
      artistChannelId: info.channel_id ?? info.uploader_id ?? undefined,
      album: info.album ?? undefined,
      durationSeconds: typeof info.duration === "number" ? info.duration : undefined,
      thumbnailUrl: info.thumbnail ?? undefined,
      format,
      streamUrl,
      httpHeaders: selected.http_headers ?? info.http_headers ?? {},
      ext,
      acodec: normalizeAudioCodec(selected.acodec ?? info.acodec ?? (format === "opus" ? "opus" : "aac")),
      mimeType: mimeTypeForExt(ext, format),
      bitrateKbps: resolveBitrateKbps(selected, info, audioOptions),
      filesize: selected.filesize ?? info.filesize ?? info.filesize_approx,
      audioOptions,
      expiresAtMs
    };

    this.cache.set(cacheKey, { extraction, expiresAtMs });
    this.pruneExpired();
    return extraction;
  }

  private async runYtDlp(videoId: string, formatSelector: string): Promise<YtDlpInfo> {
    const args = [
      "--dump-single-json",
      "--no-playlist",
      "--no-warnings",
      "--no-progress",
      "-f",
      formatSelector
    ];

    if (this.config.playerClients.length > 0) {
      args.push("--extractor-args", `youtube:player_client=${this.config.playerClients.join(",")}`);
    }
    if (this.config.poProviderBaseUrl) {
      args.push("--extractor-args", `youtubepot-bgutilhttp:base_url=${this.config.poProviderBaseUrl}`);
    }
    if (this.config.cookiesFile) {
      args.push("--cookies", this.config.cookiesFile);
    }

    args.push(`https://music.youtube.com/watch?v=${videoId}`);

    const proc = Bun.spawn({
      cmd: [this.config.ytdlpPath, ...args],
      stdout: "pipe",
      stderr: "pipe",
      env: this.config.poProviderBaseUrl
        ? { ...process.env, YT_POT_BGUTIL_BASE_URL: this.config.poProviderBaseUrl }
        : process.env
    });

    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited
    ]);

    if (code !== 0) {
      logger.warn("yt-dlp extraction failed", { videoId, formatSelector, code, stderr: stderr.trim().slice(0, 500) });
      throw new YouTubeExtractionError(`yt-dlp exited ${code} for ${videoId}: ${stderr.trim().slice(0, 300) || "no stderr"}`);
    }

    try {
      return JSON.parse(stdout) as YtDlpInfo;
    } catch (error) {
      throw new YouTubeExtractionError(`Failed to parse yt-dlp JSON for ${videoId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private pruneExpired(now = Date.now()) {
    for (const [key, entry] of this.cache) {
      if (entry.expiresAtMs <= now) {
        this.cache.delete(key);
      }
    }
  }
}
