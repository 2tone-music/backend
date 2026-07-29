import { runtimeConfig, securityConfig } from "../../config";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createHmac, timingSafeEqual } from "node:crypto";
import { basename, join, resolve } from "node:path";
import type { ProviderRegistry } from "../../providers";
import { isYouTubeHostname } from "../../providers/youtube";
import type { ProviderName } from "../../providers";
import type { AuthService } from "../auth/service";
import { assertAuthorized, type AuthorizationService } from "../authorization";
import type { DownloadQuality, DownloadTrackLease } from "./provider-adapter";
import type { ImageRef, TrackDetail } from "../../types/media";
import { logger } from "../../lib/logger";

type DownloadStatus = "queued" | "processing" | "ready" | "failed";
type DownloadKind = "track" | "album";
type DownloadItemStatus = "queued" | "processing" | "ready" | "failed";

type DownloadJob = {
  id: string;
  discordId: string;
  userId: number;
  provider: ProviderName;
  kind: DownloadKind;
  input: string;
  quality: DownloadQuality;
  format?: string;
  allowOriginalDownload: boolean;
  status: DownloadStatus;
  totalTracks: number;
  completedTracks: number;
  failedTracks: number;
  items: DownloadItem[];
  collectionUrl?: string;
  zipUrl?: string;
  zipFileName?: string;
  zipBytes?: number;
  error?: string;
  resultUrl?: string;
  resultFileId?: string;
  resultFileName?: string;
  resultBytes?: number;
  resultExpiresAt?: string;
  createdAt: string;
  updatedAt: string;
};

type DownloadItem = {
  id: string;
  trackId: string;
  title?: string;
  status: DownloadItemStatus;
  resultUrl?: string;
  resultFileId?: string;
  resultFileName?: string;
  resultBytes?: number;
  resolvedCodec?: string;
  containerExt?: string;
  qualityLabel?: string;
  error?: string;
};

type StoredDownloadFile = {
  id: string;
  ownerUserId?: number;
  ownerDiscordId?: string;
  path: string;
  fileName: string;
  bytes: number;
  mimeType: string;
  createdAt: number;
  expiresAt: number;
};

type StoredCollection = {
  id: string;
  jobId: string;
  fileIds: string[];
  zipFileId?: string;
  ownerUserId?: number;
  ownerDiscordId?: string;
  totalBytes?: number;
  createdAt: number;
  expiresAt: number;
};

type StoredDownloadFileMetadata = StoredDownloadFile & {
  type: "file";
};

type StoredCollectionMetadata = StoredCollection & {
  type: "collection";
};

type AudioProbeInfo = {
  durationSeconds: number | null;
  codecName: string | null;
};

type CoverImage = {
  path: string;
  mimeType: string;
};

function randomId() {
  const buf = new Uint8Array(12);
  crypto.getRandomValues(buf);
  return Array.from(buf, (v) => v.toString(16).padStart(2, "0")).join("");
}

function normalizeQuality(input?: string): DownloadQuality {
  const q = (input ?? "HIGH").trim().toLowerCase();
  if (["low", "128", "aac"].includes(q)) return "LOW";
  if (["high", "320", "medium"].includes(q)) return "HIGH";
  if (["lossless", "flac"].includes(q)) return "LOSSLESS";
  if (["hires", "master"].includes(q)) return "HIRES";
  return "HIGH";
}

const YOUTUBE_FORMAT_TOKENS = new Set(["opus", "m4a"]);

export function parseDownloadQuality(input?: string): { quality: DownloadQuality; format?: string } {
  const raw = (input ?? "").trim().toLowerCase();
  const token = raw.includes(":") ? raw.slice(raw.indexOf(":") + 1) : raw;
  if (YOUTUBE_FORMAT_TOKENS.has(token)) {
    return { quality: "HIGH", format: token };
  }
  return { quality: normalizeQuality(token) };
}

export function inferDownloadProvider(source: string, explicitProvider?: ProviderName): ProviderName {
  if (explicitProvider) {
    return explicitProvider;
  }

  try {
    const url = new URL(source.trim());
    const hostname = url.hostname.toLowerCase();
    if (hostname === "soundcloud.com" || hostname === "api.soundcloud.com" || hostname === "api-v2.soundcloud.com") {
      return "soundcloud";
    }

    if (hostname === "tidal.com" || hostname.endsWith(".tidal.com")) {
      return "tidal";
    }

    if (isYouTubeHostname(hostname)) {
      return "youtube";
    }
  } catch {
    return "tidal";
  }

  return "tidal";
}

function sanitizeFileName(value: string) {
  return value
    .replace(/[<>:"/\\|?*\u0000-\u001F]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

function qualityDisplayName(quality: DownloadQuality) {
  if (quality === "HIRES") return "HiRes";
  if (quality === "LOSSLESS") return "Lossless";
  if (quality === "HIGH") return "High";
  return "Low";
}

export function formatResolvedQuality(provider: ProviderName, requested: DownloadQuality, codec: string, formats: string[] = []) {
  const normalizedCodec = codec.trim().toLowerCase();
  const normalizedFormats = formats.map((format) => format.trim()).filter(Boolean);
  const requestedUnavailable = (label: string) => `${label} (${qualityDisplayName(requested)} unavailable)`;
  if (provider === "soundcloud") {
    const format = normalizedFormats[0] ?? "aac_160k";
    const label = `SoundCloud ${format}${normalizedCodec ? ` (${normalizedCodec.toUpperCase()})` : ""}`;
    const isLossless = normalizedCodec === "flac" || normalizedCodec === "alac" || normalizedCodec.startsWith("pcm_");
    if (isLossless) {
      return label;
    }
    return requested === "LOSSLESS" || requested === "HIRES" ? requestedUnavailable(label) : label;
  }

  if (provider === "youtube") {
    const codecLabel = normalizedCodec ? normalizedCodec.toUpperCase() : (normalizedFormats[0] ?? "opus").toUpperCase();
    const label = `YouTube Music ${codecLabel}`;
    return requested === "LOSSLESS" || requested === "HIRES" ? requestedUnavailable(label) : label;
  }

  if (normalizedCodec === "flac") {
    if (normalizedFormats.includes("FLAC_HIRES")) {
      return "TIDAL FLAC HiRes";
    }

    const label = "TIDAL FLAC Lossless";
    return requested === "HIRES" ? requestedUnavailable(label) : label;
  }

  if (normalizedCodec === "aac") {
    const label = "TIDAL AAC";
    return requested === "LOSSLESS" || requested === "HIRES" ? requestedUnavailable(label) : label;
  }

  return normalizedCodec ? `${provider} ${normalizedCodec.toUpperCase()}` : `${provider} ${requested}`;
}

function ffmpegHeaderArgs(headers: string) {
  return headers.trim().length > 0 ? ["-headers", headers] : [];
}

function ffmpegSupportsStrictHlsExtensions(versionOutput: string) {
  const match = versionOutput.match(/ffmpeg version (\d+)\.(\d+)/);
  if (!match) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major > 7 || (major === 7 && minor >= 2);
}

function isHlsManifest(url: string) {
  return /\.m3u8(\?|$)/i.test(url);
}

function sanitizeMetadataValue(value: unknown) {
  if (value === null || value === undefined) {
    return "";
  }

  return String(value)
    .normalize("NFKC")
    .replace(/\0/g, "")
    .replace(/[\u0001-\u001F\u007F-\u009F]/g, " ")
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function metadataArg(key: string, value: unknown) {
  const sanitized = sanitizeMetadataValue(value);
  return sanitized ? ["-metadata", `${key}=${sanitized}`] : [];
}

function formatNumberPair(value: unknown, total: unknown) {
  const number = typeof value === "number" && Number.isFinite(value) ? value : Number.parseInt(String(value ?? ""), 10);
  const totalNumber = typeof total === "number" && Number.isFinite(total) ? total : Number.parseInt(String(total ?? ""), 10);
  if (!Number.isFinite(number) || number <= 0) {
    return "";
  }

  return Number.isFinite(totalNumber) && totalNumber > 0 ? `${number}/${totalNumber}` : String(number);
}

function normalizeReleaseDate(value: unknown) {
  const sanitized = sanitizeMetadataValue(value);
  return sanitized.match(/^\d{4}(?:-\d{2}(?:-\d{2})?)?/)?.[0] ?? sanitized;
}

function detectImageMimeType(bytes: Uint8Array) {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { mimeType: "image/png", ext: "png" };
  }

  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mimeType: "image/jpeg", ext: "jpg" };
  }

  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return { mimeType: "image/webp", ext: "webp" };
  }

  return { mimeType: "image/jpeg", ext: "jpg" };
}

function safeJsonParse<T>(value: string): T | null {
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

export class DownloadService {
  private jobs = new Map<string, DownloadJob>();
  private queue: string[] = [];
  private processing = false;
  private activeJobs = 0;
  private ffmpegChecked = false;
  private ffmpegAvailable = false;
  private ffmpegError: string | null = null;
  private ffmpegSupportsStrictHlsExtensions = false;
  private readonly storedFiles = new Map<string, StoredDownloadFile>();
  private readonly fileTtlMs = 24 * 60 * 60 * 1000;
  private readonly zipTtlMs = this.fileTtlMs;
  private readonly zipThresholdBytes = 1024 * 1024 * 1024;
  private readonly downloadDir = join(runtimeConfig.playbackCacheDir, "..", "downloads");
  private readonly downloadStoreMaxBytes = runtimeConfig.downloadStoreMaxBytes;
  private readonly downloadStorePerUserMaxBytes = runtimeConfig.downloadStorePerUserMaxBytes;
  private readonly ffmpegTimeoutMs = runtimeConfig.downloadFfmpegTimeoutSeconds * 1000;
  private readonly ffprobeTimeoutMs = runtimeConfig.downloadFfprobeTimeoutSeconds * 1000;
  private readonly remuxAttempts = 2;
  private readonly maxTracksPerCollection = 300;
  private readonly maxQueueDepth = 200;
  private readonly maxActivePerUser = 1;
  private readonly maxConcurrentJobs = Math.max(1, runtimeConfig.playbackAccountConcurrencyPerAccount);
  private readonly collectionConcurrency = 1;
  private readonly collections = new Map<string, StoredCollection>();
  private readonly resolvedDownloadDir = resolve(this.downloadDir);
  private readonly metadataSuffix = ".download.json";
  private readonly collectionMetadataSuffix = ".collection.json";
  private readonly signingSecret = securityConfig.downloadUrlSigningSecret || "dev-download-signing-secret";
  private readonly initPromise: Promise<void>;

  constructor(
    private readonly authService: AuthService,
    private readonly authorizationService: AuthorizationService,
    private readonly providerRegistry: ProviderRegistry
  ) {
    void this.checkFfmpegAvailability();
    this.initPromise = this.initializeDownloadStore();
    const cleanupTimer = setInterval(() => {
      void this.cleanupExpiredFiles();
    }, 10 * 60 * 1000);
    cleanupTimer.unref?.();
  }

  async createJob(input: { discordId: string; source: string; quality?: string; provider?: ProviderName }) {
    await this.ensureDownloadStoreInitialized();
    const provider = inferDownloadProvider(input.source, input.provider);
    const downloadProvider = this.providerRegistry.getDownloadAdapter(provider);
    const user = await this.authService.getUserByDiscordId(input.discordId);
    if (!user) {
      throw new Error("Discord account is not linked to a 2tone user");
    }
    if (user.status !== "active") {
      throw new Error("User is disabled");
    }

    if (this.queue.length >= this.maxQueueDepth) {
      throw new Error("Download queue is full, try again later");
    }

    const userActive = [...this.jobs.values()].filter((job) =>
      job.discordId === input.discordId && (job.status === "queued" || job.status === "processing")
    ).length;
    if (userActive >= this.maxActivePerUser) {
      throw new Error("Too many active jobs for this user");
    }

    const parsedSource = downloadProvider.parseSource(input.source);
    if (!parsedSource) {
      throw new Error(`Unsupported input for provider ${provider}.`);
    }

    const { quality, format } = parseDownloadQuality(input.quality);
    assertAuthorized(this.authorizationService.canUseDownloadProvider(user, provider));
    const allowOriginalDownload = this.authorizationService.canDownloadSoundCloudOriginal(user);

    const now = new Date().toISOString();
    const id = randomId();
    const job: DownloadJob = {
      id,
      discordId: input.discordId,
      userId: user.id,
      provider,
      kind: parsedSource.kind,
      input: parsedSource.id,
      quality,
      format,
      allowOriginalDownload,
      status: "queued",
      totalTracks: parsedSource.kind === "track" ? 1 : 0,
      completedTracks: 0,
      failedTracks: 0,
      items: parsedSource.kind === "track" ? [{ id: randomId(), trackId: parsedSource.id, status: "queued" }] : [],
      createdAt: now,
      updatedAt: now
    };
    this.jobs.set(id, job);
    this.queue.push(id);
    void this.pumpQueue();
    return job;
  }

  getJob(id: string, discordId: string) {
    const job = this.jobs.get(id);
    if (!job || job.discordId !== discordId) return null;
    return job;
  }

  async getStoredFile(fileId: string, signature?: string | null, expires?: string | null) {
    await this.ensureDownloadStoreInitialized();
    if (!this.verifySignedToken("file", fileId, expires, signature)) {
      return null;
    }

    return this.getStoredFileById(fileId);
  }

  async getStoredFileForCollection(fileId: string) {
    await this.ensureDownloadStoreInitialized();
    return this.getStoredFileById(fileId);
  }

  async deleteStoredFileForBot(fileId: string, discordId: string) {
    await this.ensureDownloadStoreInitialized();
    const job = [...this.jobs.values()].find((item) =>
      item.discordId === discordId
      && (
        item.resultFileId === fileId
        || item.items.some((jobItem) => jobItem.resultFileId === fileId)
      )
    );
    if (!job) {
      return false;
    }

    const file = this.storedFiles.get(fileId);
    if (!file) {
      return false;
    }

    this.storedFiles.delete(fileId);
    await this.removeStoredFile(file);
    if (job.resultFileId === fileId) {
      job.resultFileId = undefined;
      job.resultUrl = undefined;
    }
    for (const item of job.items) {
      if (item.resultFileId === fileId) {
        item.resultFileId = undefined;
        item.resultUrl = undefined;
      }
    }

    job.updatedAt = new Date().toISOString();
    return true;
  }

  private getStoredFileById(fileId: string) {
    const file = this.storedFiles.get(fileId);
    if (!file) {
      return null;
    }

    if (file.expiresAt <= Date.now()) {
      this.storedFiles.delete(fileId);
      void this.removeStoredFile(file);
      return null;
    }

    return file;
  }

  async getCollection(collectionId: string, signature?: string | null, expires?: string | null) {
    await this.ensureDownloadStoreInitialized();
    if (!this.verifySignedToken("collection", collectionId, expires, signature)) {
      return null;
    }

    const collection = this.collections.get(collectionId);
    if (!collection) return null;
    if (collection.expiresAt <= Date.now()) {
      this.collections.delete(collectionId);
      void this.removeCollectionMetadata(collection.id);
      return null;
    }

    return collection;
  }

  async getOrCreateCollectionZip(collection: StoredCollection) {
    await this.ensureDownloadStoreInitialized();
    if (collection.zipFileId) {
      const existing = this.getStoredFileById(collection.zipFileId);
      if (existing) {
        return existing;
      }
      collection.zipFileId = undefined;
    }

    const files = collection.fileIds
      .map((fileId) => this.getStoredFileById(fileId))
      .filter(Boolean) as StoredDownloadFile[];
    if (files.length === 0) {
      return null;
    }

    const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
    if (totalBytes > this.zipThresholdBytes) {
      return null;
    }

    const zipPath = join(this.downloadDir, `${collection.jobId}-collection-${collection.id}.zip`);
    const zipOk = await this.createZipArchive(
      files.map((file) => ({
        path: file.path,
        archiveName: file.fileName
      })),
      zipPath
    );
    if (!zipOk) {
      await rm(zipPath, { force: true }).catch(() => undefined);
      return null;
    }

    const stored = await this.storeLocalFile(zipPath, `${collection.jobId}.zip`, {
      ttlMs: Math.max(collection.expiresAt - Date.now(), 60_000),
      overrideMimeType: "application/zip",
      preserveSourcePath: true,
      ownerUserId: collection.ownerUserId,
      ownerDiscordId: collection.ownerDiscordId
    });
    const file = this.getStoredFileById(stored.id);
    collection.zipFileId = stored.id;
    collection.totalBytes = totalBytes;
    await this.persistCollectionMetadata(collection);
    return file;
  }

  private async pumpQueue() {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length > 0 && this.activeJobs < this.maxConcurrentJobs) {
        const id = this.queue.shift();
        if (!id) continue;
        const job = this.jobs.get(id);
        if (!job) continue;
        this.activeJobs += 1;
        void this.runQueuedJob(job);
      }
    } finally {
      this.processing = false;
    }
  }

  private async runQueuedJob(job: DownloadJob) {
    try {
      await this.processJob(job);
    } finally {
      this.activeJobs = Math.max(0, this.activeJobs - 1);
      void this.pumpQueue();
    }
  }

  private async processJob(job: DownloadJob) {
    await this.checkFfmpegAvailability();
    if (!this.ffmpegAvailable) {
      job.status = "failed";
      job.error = `ffmpeg is not available: ${this.ffmpegError ?? "not found in PATH"}`;
      job.updatedAt = new Date().toISOString();
      return;
    }

    job.status = "processing";
    job.updatedAt = new Date().toISOString();
    try {
      if (job.kind === "track") {
        const item = job.items[0]!;
        item.status = "processing";
        logger.info("Download track job started", {
          jobId: job.id,
          provider: job.provider,
          trackId: item.trackId
        });
        const uploaded = await this.buildAndStoreAudio(job.provider, job.userId, item.trackId, job.quality, job.allowOriginalDownload, job.format);
        item.status = "ready";
        item.resultUrl = uploaded.url;
        item.resultFileId = uploaded.id;
        item.resultFileName = uploaded.fileName;
        item.resultBytes = uploaded.bytes;
        item.resolvedCodec = uploaded.codec;
        item.containerExt = uploaded.ext;
        item.qualityLabel = uploaded.qualityLabel;
      job.resultUrl = uploaded.url;
      job.resultFileId = uploaded.id;
      job.resultFileName = uploaded.fileName;
      job.resultBytes = uploaded.bytes;
      job.resultExpiresAt = uploaded.expiresAt;
      job.completedTracks = 1;
      logger.info("Download track job ready", {
        jobId: job.id,
        provider: job.provider,
        trackId: item.trackId,
        bytes: uploaded.bytes,
        codec: uploaded.codec,
        ext: uploaded.ext
      });
      } else {
        await this.processAlbumJob(job);
      }
      job.status = "ready";
      job.updatedAt = new Date().toISOString();
    } catch (error) {
      job.status = "failed";
      job.error = error instanceof Error ? error.message : "Unknown download error";
      job.updatedAt = new Date().toISOString();
    }
  }

  private async processAlbumJob(job: DownloadJob) {
    const downloadProvider = this.providerRegistry.getDownloadAdapter(job.provider);
    const tracks = await downloadProvider.getAlbumTracks(job.input);
    if (tracks.length === 0) {
      throw new Error("Album has no tracks");
    }
    if (tracks.length > this.maxTracksPerCollection) {
      throw new Error(`Album has too many tracks (${tracks.length}), max is ${this.maxTracksPerCollection}`);
    }

    job.items = tracks.map((track) => ({
      id: randomId(),
      trackId: track.id,
      title: track.title,
      status: "queued" as const
    }));
    job.totalTracks = job.items.length;
    job.completedTracks = 0;
    job.failedTracks = 0;
    job.updatedAt = new Date().toISOString();
    logger.info("Download album job expanded", {
      jobId: job.id,
      provider: job.provider,
      trackCount: job.items.length
    });

    let cursor = 0;
    const workers = Array.from({ length: Math.min(this.collectionConcurrency, job.items.length) }, async () => {
      while (true) {
        const current = cursor++;
        if (current >= job.items.length) return;
        const item = job.items[current]!;
        item.status = "processing";
        logger.info("Download album track started", {
          jobId: job.id,
          provider: job.provider,
          trackIndex: current + 1,
          trackCount: job.items.length,
          trackId: item.trackId,
          title: item.title
        });
        try {
          const uploaded = await this.buildAndStoreAudio(job.provider, job.userId, item.trackId, job.quality, job.allowOriginalDownload, job.format);
          item.status = "ready";
          item.resultUrl = uploaded.url;
          item.resultFileId = uploaded.id;
          item.resultFileName = uploaded.fileName;
          item.resultBytes = uploaded.bytes;
          item.resolvedCodec = uploaded.codec;
          item.containerExt = uploaded.ext;
          item.qualityLabel = uploaded.qualityLabel;
          job.completedTracks += 1;
          logger.info("Download album track ready", {
            jobId: job.id,
            provider: job.provider,
            trackIndex: current + 1,
            trackCount: job.items.length,
            trackId: item.trackId,
            bytes: uploaded.bytes,
            codec: uploaded.codec,
            ext: uploaded.ext
          });
        } catch (error) {
          item.status = "failed";
          item.error = error instanceof Error ? error.message : "Unknown track error";
          job.failedTracks += 1;
          logger.warn("Download album track failed", {
            jobId: job.id,
            provider: job.provider,
            trackIndex: current + 1,
            trackCount: job.items.length,
            trackId: item.trackId,
            message: item.error
          });
        } finally {
          job.updatedAt = new Date().toISOString();
        }
      }
    });
    await Promise.all(workers);

    const fileIds = job.items
      .filter((item) => item.status === "ready")
      .map((item) => item.resultFileId ?? "")
      .filter((id) => id.length > 0);
    const collectionId = randomId();
    const collection: StoredCollection = {
      id: collectionId,
      jobId: job.id,
      fileIds,
      ownerUserId: job.userId,
      ownerDiscordId: job.discordId,
      createdAt: Date.now(),
      expiresAt: Date.now() + this.fileTtlMs
    };

    const readyFiles = fileIds
      .map((fileId) => this.storedFiles.get(fileId))
      .filter(Boolean) as StoredDownloadFile[];
    const totalBytes = readyFiles.reduce((sum, file) => sum + file.bytes, 0);
    collection.totalBytes = totalBytes;

    if (readyFiles.length > 0 && totalBytes <= this.zipThresholdBytes) {
      const zipPath = join(this.downloadDir, `${job.id}-collection.zip`);
      const zipOk = await this.createZipArchive(
        readyFiles.map((file) => ({
          path: file.path,
          archiveName: file.fileName
        })),
        zipPath
      );
      if (zipOk) {
        const zipStored = await this.storeLocalFile(zipPath, `${job.id}.zip`, {
          ttlMs: this.zipTtlMs,
          overrideMimeType: "application/zip",
          preserveSourcePath: true,
          ownerUserId: job.userId,
          ownerDiscordId: job.discordId
        });
        collection.zipFileId = zipStored.id;
        job.resultUrl = zipStored.url;
        job.resultFileId = zipStored.id;
        job.resultFileName = zipStored.fileName;
        job.resultBytes = zipStored.bytes;
        job.resultExpiresAt = zipStored.expiresAt;
        job.zipUrl = zipStored.url;
        job.zipFileName = zipStored.fileName;
        job.zipBytes = zipStored.bytes;
      } else {
        await rm(zipPath, { force: true });
      }
    }
    this.collections.set(collectionId, collection);
    await this.persistCollectionMetadata(collection);
    const base = (runtimeConfig.publicBaseUrl ?? "").replace(/\/+$/, "");
    job.collectionUrl = this.buildSignedUrl(base, "collection", collectionId, collection.expiresAt);
    if (readyFiles.length > 0 && totalBytes <= this.zipThresholdBytes) {
      job.zipUrl = this.buildSignedCollectionZipUrl(base, collection);
    }
    job.resultUrl = job.resultUrl ?? job.collectionUrl;
    if (!job.resultExpiresAt) {
      job.resultExpiresAt = new Date(Date.now() + this.fileTtlMs).toISOString();
    }
  }

  private async buildAndStoreAudio(provider: ProviderName, userId: number, trackId: string, quality: DownloadQuality, allowOriginalDownload: boolean, format?: string) {
    const downloadProvider = this.providerRegistry.getDownloadAdapter(provider);
    await mkdir(this.downloadDir, { recursive: true });
    const temporarySession = await this.authService.issueTemporarySessionForUser(userId, 900);
    const authHeaders = `Authorization: Bearer ${temporarySession.sessionToken}\r\n`;
    let outPath = "";

    try {
      const leaseFactory =
        downloadProvider.prepareTrackDownloadLease?.bind(downloadProvider)
        ?? downloadProvider.createTrackDownloadLease.bind(downloadProvider);
      logger.info("Download track lease prepare started", {
        provider,
        trackId,
        quality,
        warmed: Boolean(downloadProvider.prepareTrackDownloadLease)
      });
      const lease = await leaseFactory({
        userId,
        clientIp: "unknown",
        trackId,
        quality,
        allowOriginalDownload,
        format
      });
      logger.info("Download track lease prepare finished", {
        provider,
        trackId,
        formats: lease.formats ?? [],
        presentation: lease.trackPresentation ?? "FULL"
      });

      if (lease.trackPresentation === "PREVIEW") {
        throw new Error(`Track is only available as preview (${lease.previewReason ?? "unknown reason"})`);
      }

      const manifestUrl = lease.manifestUrl;
      const inputHeaders = lease.requestHeaders ?? authHeaders;
      const track = await downloadProvider.getTrack(trackId);
      const title = this.displayTrackTitle(track) || `Track ${trackId}`;
      const artist = track.artists?.map((a) => a.name).filter(Boolean).join(", ") || "Unknown Artist";
      const album = track.album?.title || "Unknown Album";
      const albumArtist = track.album?.artists?.map((a) => a.name).filter(Boolean).join(", ") || artist;
      const metadataArgs = this.buildMetadataArgs(provider, track, quality, lease, { title, artist, album, albumArtist });
      const expectedDurationSeconds = this.resolveTrackDurationSeconds(track);
      const remuxTimeoutMs = this.resolveRemuxTimeoutMs(expectedDurationSeconds);
      const baseName = sanitizeFileName(`${artist} - ${title}`) || `${trackId}-${quality}`;
      const codec = await this.probeAudioCodec(manifestUrl, inputHeaders);
      const ext = this.codecToExtension(codec);
      if (!ext) {
        throw new Error(`Unsupported source codec for copy-only export: ${codec || "unknown"}`);
      }
      outPath = join(this.downloadDir, `${randomId()}-${baseName}.${ext}`);
      const cover = await this.fetchCoverImage(provider, track);
      const supportsAttachedCover = Boolean(cover) && this.supportsAttachedCover(ext);
      const outputFormatArgs = ext === "m4a"
        ? ["-f", "mp4"]
        : ext === "opus"
          ? ["-f", "opus"]
          : ext === "ogg"
            ? ["-f", "ogg"]
            : [];
      logger.info("Download track remux started", {
        provider,
        trackId,
        codec,
        ext,
        hasCover: Boolean(cover),
        embedsCover: supportsAttachedCover,
        timeoutSeconds: Math.round(remuxTimeoutMs / 1000)
      });

      const remuxArgs = [
        "-y",
        "-protocol_whitelist", "file,http,https,tcp,tls,crypto,data",
        ...this.hlsExtensionArgs(manifestUrl),
        ...ffmpegHeaderArgs(inputHeaders),
        "-i", manifestUrl,
        ...(supportsAttachedCover ? ["-i", cover!.path] : ["-vn"]),
        ...(supportsAttachedCover ? ["-map", "0:a", "-map", "1:v?"] : []),
        "-map_metadata", "-1",
        ...metadataArgs,
        "-c:a", "copy",
        ...(supportsAttachedCover ? ["-c:v", "copy", "-disposition:v:0", "attached_pic"] : []),
        ...outputFormatArgs,
        outPath
      ];
      let remuxResult: Awaited<ReturnType<typeof this.runFfmpeg>> | null = null;
      for (let attempt = 1; attempt <= this.remuxAttempts; attempt += 1) {
        if (attempt > 1) {
          await rm(outPath, { force: true }).catch(() => undefined);
          logger.warn("Download track remux retrying", {
            provider,
            trackId,
            attempt,
            maxAttempts: this.remuxAttempts,
            previousError: remuxResult?.error
          });
        }
        remuxResult = await this.runFfmpeg(remuxArgs, remuxTimeoutMs);
        if (remuxResult.ok) {
          break;
        }
      }
      if (cover) {
        await rm(cover.path, { force: true }).catch(() => undefined);
      }
      if (!remuxResult?.ok) {
        logger.warn("Download track remux failed", {
          provider,
          trackId,
          codec,
          ext,
          error: remuxResult?.error ?? "unknown"
        });
        throw new Error(`ffmpeg copy failed: ${remuxResult?.error ?? "unknown"}`);
      }
      logger.info("Download track remux finished", {
        provider,
        trackId,
        codec,
        ext
      });

      await this.validateTags(outPath, {
        title,
        artist,
        album
      });
      await this.validateOutputIntegrity(outPath, expectedDurationSeconds);

      const stored = await this.storeLocalFile(outPath, `${baseName}.${ext}`, {
        ownerUserId: userId
      });
      return {
        ...stored,
        codec,
        ext,
        qualityLabel: formatResolvedQuality(provider, quality, codec, lease.formats)
      };
    } finally {
      await this.authService.logout(temporarySession.sessionToken);
    }
  }

  private buildMetadataArgs(
    provider: ProviderName,
    track: TrackDetail,
    quality: DownloadQuality,
    lease: DownloadTrackLease,
    values: { title: string; artist: string; album: string; albumArtist: string }
  ) {
    const raw = track as unknown as {
      trackNumber?: number;
      volumeNumber?: number;
      discNumber?: number;
      streamStartDate?: string;
    };
    const trackNumber = formatNumberPair(raw.trackNumber, track.album?.numberOfItems);
    const discNumber = formatNumberPair(raw.volumeNumber ?? raw.discNumber, track.album?.numberOfVolumes);
    const releaseDate = normalizeReleaseDate(track.album?.releaseDate ?? track.releaseDate ?? raw.streamStartDate);
    const lyrics = track.lyrics?.subtitles || track.lyrics?.text || "";
    const comment = JSON.stringify({
      provider,
      trackId: track.ref?.id ?? null,
      albumId: track.album?.ref?.id ?? null,
      audioQuality: quality,
      explicit: Boolean(track.explicit),
      formats: lease.formats ?? []
    });

    return [
      ...metadataArg("title", values.title),
      ...metadataArg("artist", values.artist),
      ...metadataArg("album", values.album),
      ...metadataArg("album_artist", values.albumArtist),
      ...metadataArg("albumartist", values.albumArtist),
      ...metadataArg("track", trackNumber),
      ...metadataArg("tracknumber", trackNumber),
      ...metadataArg("disc", discNumber),
      ...metadataArg("discnumber", discNumber),
      ...metadataArg("date", releaseDate),
      ...metadataArg("isrc", track.isrc),
      ...metadataArg("copyright", track.copyright ?? track.album?.copyright),
      ...metadataArg("lyrics", lyrics),
      ...metadataArg("comment", comment)
    ];
  }

  private displayTrackTitle(track: TrackDetail) {
    const title = sanitizeMetadataValue(track.title);
    const version = sanitizeMetadataValue(track.version);
    if (!title || !version || title.toLowerCase().includes(version.toLowerCase())) {
      return title;
    }

    return `${title} (${version})`;
  }

  private supportsAttachedCover(ext: string) {
    return ext === "flac" || ext === "mp3" || ext === "m4a";
  }

  private async fetchCoverImage(provider: ProviderName, track: TrackDetail): Promise<CoverImage | null> {
    const image = track.album?.image ?? track.image;
    const url = await this.resolveImageUrl(provider, image);
    if (!url) {
      return null;
    }

    try {
      const response = await fetch(this.upgradeArtworkUrl(provider, url));
      if (!response.ok) {
        return null;
      }

      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.byteLength === 0) {
        return null;
      }

      const detected = detectImageMimeType(bytes);
      const path = join(this.downloadDir, `${randomId()}-cover.${detected.ext}`);
      await writeFile(path, bytes);
      return {
        path,
        mimeType: detected.mimeType
      };
    } catch {
      return null;
    }
  }

  private async resolveImageUrl(provider: ProviderName, image: ImageRef | undefined) {
    if (image?.url && !image.url.includes("/artworks/")) {
      return image.url;
    }

    if (image?.artworkId) {
      try {
        const artwork = await this.providerRegistry.getCatalogClient(provider).getArtwork(image.artworkId);
        return artwork.variants?.[0]?.url ?? artwork.image?.url ?? image.url;
      } catch {
        return image.url;
      }
    }

    return image?.url;
  }

  private upgradeArtworkUrl(provider: ProviderName, url: string) {
    if (provider !== "soundcloud") {
      return url;
    }

    return url
      .replace(/-large(\.[a-z0-9]+)$/i, "-t500x500$1")
      .replace(/-t\d+x\d+(\.[a-z0-9]+)$/i, "-t500x500$1");
  }

  private async storeLocalFile(path: string, filename: string, options: {
    ttlMs?: number;
    overrideMimeType?: string;
    preserveSourcePath?: boolean;
    ownerUserId?: number;
    ownerDiscordId?: string;
  } = {}) {
    await this.ensureDownloadStoreInitialized();
    const id = randomId();
    const info = await stat(path);
    const ext = filename.split(".").pop()?.toLowerCase() ?? "";
    const mimeType = options.overrideMimeType ?? (ext === "flac"
      ? "audio/flac"
      : ext === "m4a"
        ? "audio/mp4"
        : ext === "mp3"
          ? "audio/mpeg"
          : ext === "wav"
            ? "audio/wav"
            : ext === "opus" || ext === "ogg"
              ? "audio/ogg"
              : "application/octet-stream");
    const storedPath = options.preserveSourcePath ? path : join(this.downloadDir, `${id}-${filename}`);
    if (!options.preserveSourcePath) {
      await Bun.write(storedPath, Bun.file(path));
      await rm(path, { force: true });
    }

    const storedFile = {
      id,
      ownerUserId: options.ownerUserId,
      ownerDiscordId: options.ownerDiscordId,
      path: resolve(storedPath),
      fileName: filename,
      bytes: info.size,
      mimeType,
      createdAt: Date.now(),
      expiresAt: Date.now() + (options.ttlMs ?? this.fileTtlMs)
    };
    this.storedFiles.set(id, storedFile);
    await this.persistFileMetadata(storedFile);
    await this.enforceDownloadStoreLimits(new Set([id]));

    const base = (runtimeConfig.publicBaseUrl ?? "").replace(/\/+$/, "");
    return {
      id,
      url: this.buildSignedUrl(base, "file", id, storedFile.expiresAt),
      fileName: filename,
      bytes: info.size,
      expiresAt: new Date(storedFile.expiresAt).toISOString()
    };
  }

  private async ensureDownloadStoreInitialized() {
    await this.initPromise;
  }

  private async initializeDownloadStore() {
    await mkdir(this.downloadDir, { recursive: true });
    const items = await readdir(this.downloadDir).catch(() => []);
    const knownPaths = new Set<string>();

    for (const item of items) {
      if (!item.endsWith(this.metadataSuffix)) continue;
      const metadataPath = join(this.downloadDir, item);
      knownPaths.add(resolve(metadataPath));
      const raw = await readFile(metadataPath, "utf8").catch(() => null);
      const metadata = raw ? safeJsonParse<StoredDownloadFileMetadata>(raw) : null;
      if (!metadata || metadata.type !== "file" || !metadata.id || !metadata.path) {
        await rm(metadataPath, { force: true });
        continue;
      }

      const filePath = resolve(metadata.path);
      knownPaths.add(filePath);
      if (!this.isWithinDownloadDir(filePath) || metadata.expiresAt <= Date.now()) {
        await rm(filePath, { force: true }).catch(() => undefined);
        await rm(metadataPath, { force: true });
        continue;
      }

      const info = await stat(filePath).catch(() => null);
      if (!info?.isFile()) {
        await rm(metadataPath, { force: true });
        continue;
      }

      this.storedFiles.set(metadata.id, {
        id: metadata.id,
        ownerUserId: metadata.ownerUserId,
        ownerDiscordId: metadata.ownerDiscordId,
        path: filePath,
        fileName: metadata.fileName,
        bytes: info.size,
        mimeType: metadata.mimeType,
        createdAt: metadata.createdAt,
        expiresAt: metadata.expiresAt
      });
    }

    for (const item of items) {
      if (!item.endsWith(this.collectionMetadataSuffix)) continue;
      const metadataPath = join(this.downloadDir, item);
      knownPaths.add(resolve(metadataPath));
      const raw = await readFile(metadataPath, "utf8").catch(() => null);
      const metadata = raw ? safeJsonParse<StoredCollectionMetadata>(raw) : null;
      if (!metadata || metadata.type !== "collection" || !metadata.id || !Array.isArray(metadata.fileIds) || metadata.expiresAt <= Date.now()) {
        await rm(metadataPath, { force: true });
        continue;
      }

      this.collections.set(metadata.id, {
        id: metadata.id,
        jobId: metadata.jobId,
        fileIds: metadata.fileIds,
        zipFileId: metadata.zipFileId,
        ownerUserId: metadata.ownerUserId,
        ownerDiscordId: metadata.ownerDiscordId,
        totalBytes: metadata.totalBytes,
        createdAt: metadata.createdAt,
        expiresAt: metadata.expiresAt
      });
    }

    await this.removeOrphanedDownloadArtifacts(knownPaths);
    await this.cleanupExpiredFiles();
  }

  private async removeOrphanedDownloadArtifacts(knownPaths: Set<string>) {
    const items = await readdir(this.downloadDir).catch(() => []);
    for (const item of items) {
      const path = join(this.downloadDir, item);
      const resolvedPath = resolve(path);
      if (knownPaths.has(resolvedPath)) continue;
      if (!this.isWithinDownloadDir(resolvedPath)) continue;

      const info = await stat(resolvedPath).catch(() => null);
      if (!info) continue;
      if (info.isDirectory() && item.startsWith("zip-stage-")) {
        await rm(resolvedPath, { recursive: true, force: true });
        continue;
      }

      if (info.isFile() && !item.endsWith(this.metadataSuffix) && !item.endsWith(this.collectionMetadataSuffix)) {
        await rm(resolvedPath, { force: true });
      }
    }
  }

  private async persistFileMetadata(file: StoredDownloadFile) {
    await writeFile(this.fileMetadataPath(file.id), JSON.stringify({
      type: "file",
      ...file
    } satisfies StoredDownloadFileMetadata));
  }

  private async persistCollectionMetadata(collection: StoredCollection) {
    await writeFile(this.collectionMetadataPath(collection.id), JSON.stringify({
      type: "collection",
      ...collection
    } satisfies StoredCollectionMetadata));
  }

  private async removeStoredFile(file: StoredDownloadFile) {
    await rm(file.path, { force: true }).catch(() => undefined);
    await rm(this.fileMetadataPath(file.id), { force: true }).catch(() => undefined);
  }

  private async removeCollectionMetadata(collectionId: string) {
    await rm(this.collectionMetadataPath(collectionId), { force: true }).catch(() => undefined);
  }

  private fileMetadataPath(id: string) {
    return join(this.downloadDir, `${id}${this.metadataSuffix}`);
  }

  private collectionMetadataPath(id: string) {
    return join(this.downloadDir, `${id}${this.collectionMetadataSuffix}`);
  }

  private isWithinDownloadDir(path: string) {
    const resolvedPath = resolve(path);
    return resolvedPath === this.resolvedDownloadDir || resolvedPath.startsWith(`${this.resolvedDownloadDir}${/^[A-Za-z]:/.test(this.resolvedDownloadDir) ? "\\" : "/"}`);
  }

  private buildSignedUrl(base: string, kind: "file" | "collection", id: string, expiresAt: number) {
    const signature = this.signToken(kind, id, expiresAt);
    return `${base}/downloads/${kind === "file" ? "files" : "collections"}/${id}?expires=${expiresAt}&signature=${signature}`;
  }

  buildSignedFileUrl(file: StoredDownloadFile) {
    return this.buildSignedUrl("", "file", file.id, file.expiresAt);
  }

  buildSignedCollectionZipUrl(base: string, collection: StoredCollection) {
    const signature = this.signToken("collection", collection.id, collection.expiresAt);
    return `${base}/downloads/collections/${collection.id}/zip?expires=${collection.expiresAt}&signature=${signature}`;
  }

  private signToken(kind: "file" | "collection", id: string, expiresAt: number) {
    return createHmac("sha256", this.signingSecret)
      .update(`${kind}:${id}:${expiresAt}`)
      .digest("base64url");
  }

  private verifySignedToken(kind: "file" | "collection", id: string, expires: string | null | undefined, signature: string | null | undefined) {
    if (!expires || !signature) return false;
    const expiresAt = Number.parseInt(expires, 10);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;

    const expected = this.signToken(kind, id, expiresAt);
    const expectedBytes = Buffer.from(expected);
    const actualBytes = Buffer.from(signature);
    return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
  }

  private async runProcess(command: string, args: string[], timeoutMs: number) {
    try {
      const proc = Bun.spawn({
        cmd: [command, ...args],
        stdout: "pipe",
        stderr: "pipe"
      });
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        proc.kill();
      }, timeoutMs);
      const [stdout, stderr, code] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited
      ]);
      clearTimeout(timer);
      if (timedOut) {
        return { ok: false as const, timedOut: true, error: `${command} timed out after ${Math.round(timeoutMs / 1000)}s` };
      }
      if (code !== 0) {
        return { ok: false as const, timedOut: false, error: `${stderr || stdout}`.trim() || `${command} exit ${code}` };
      }
      return { ok: true as const, timedOut: false, stdout, stderr };
    } catch (error) {
      return { ok: false as const, timedOut: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async runFfmpeg(args: string[], timeoutMs = this.ffmpegTimeoutMs) {
    return this.runProcess("ffmpeg", args, timeoutMs);
  }

  private async probeAudioCodec(manifestUrl: string, inputHeaders: string) {
    try {
      const result = await this.runFfprobe([
        "-v", "error",
        "-protocol_whitelist", "file,http,https,tcp,tls,crypto,data",
        ...this.hlsExtensionArgs(manifestUrl),
        ...ffmpegHeaderArgs(inputHeaders),
        "-select_streams", "a:0",
        "-show_entries", "stream=codec_name",
        "-of", "default=noprint_wrappers=1:nokey=1",
        manifestUrl
      ]);
      if (!result.ok) {
        throw new Error(result.error);
      }

      return result.stdout.trim().split(/\r?\n/)[0]?.trim().toLowerCase() || "";
    } catch (error) {
      throw new Error(`ffprobe failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async runFfprobe(args: string[]) {
    return this.runProcess("ffprobe", args, this.ffprobeTimeoutMs);
  }

  private codecToExtension(codec: string) {
    if (!codec) return null;
    if (codec === "flac") return "flac";
    if (codec === "aac") return "m4a";
    if (codec === "alac") return "m4a";
    if (codec === "opus") return "opus";
    if (codec === "vorbis") return "ogg";
    if (codec === "ac3") return "ac3";
    if (codec === "eac3") return "eac3";
    if (codec === "mp3") return "mp3";
    if (codec.startsWith("pcm_")) return "wav";
    return null;
  }

  private hlsExtensionArgs(manifestUrl: string) {
    if (!isHlsManifest(manifestUrl)) {
      return [];
    }
    const args = ["-allowed_extensions", "all"];
    if (this.ffmpegSupportsStrictHlsExtensions) {
      args.push("-allowed_segment_extensions", "all", "-extension_picky", "false");
    }
    return args;
  }

  private async checkFfmpegAvailability() {
    if (this.ffmpegChecked) {
      return;
    }
    this.ffmpegChecked = true;

    try {
      const proc = Bun.spawn({
        cmd: ["ffmpeg", "-version"],
        stdout: "pipe",
        stderr: "pipe"
      });
      const code = await proc.exited;
      if (code === 0) {
        this.ffmpegAvailable = true;
        this.ffmpegError = null;
        this.ffmpegSupportsStrictHlsExtensions = ffmpegSupportsStrictHlsExtensions(await new Response(proc.stdout).text());
        return;
      }

      const stderr = await new Response(proc.stderr).text();
      this.ffmpegAvailable = false;
      this.ffmpegError = stderr.trim() || `exit code ${code}`;
    } catch (error) {
      this.ffmpegAvailable = false;
      this.ffmpegError = error instanceof Error ? error.message : String(error);
    }
  }

  private async cleanupExpiredFiles() {
    const now = Date.now();
    for (const [id, file] of this.storedFiles) {
      if (file.expiresAt > now) continue;
      this.storedFiles.delete(id);
      await this.removeStoredFile(file);
    }
    for (const [id, collection] of this.collections) {
      if (collection.expiresAt <= now) {
        this.collections.delete(id);
        await this.removeCollectionMetadata(id);
      }
    }
    await this.enforceDownloadStoreLimits();
  }

  private async enforceDownloadStoreLimits(protectedFileIds = new Set<string>()) {
    await this.enforcePerUserDownloadStoreLimit(protectedFileIds);
    await this.enforceGlobalDownloadStoreLimit(protectedFileIds);
  }

  private async enforcePerUserDownloadStoreLimit(protectedFileIds: Set<string>) {
    const byUser = new Map<number, StoredDownloadFile[]>();
    for (const file of this.storedFiles.values()) {
      if (file.ownerUserId === undefined) continue;
      const files = byUser.get(file.ownerUserId) ?? [];
      files.push(file);
      byUser.set(file.ownerUserId, files);
    }

    for (const [userId, files] of byUser) {
      let total = files.reduce((sum, file) => sum + file.bytes, 0);
      if (total <= this.downloadStorePerUserMaxBytes) continue;

      const candidates = files
        .filter((file) => !protectedFileIds.has(file.id))
        .sort((left, right) => left.createdAt - right.createdAt);

      for (const file of candidates) {
        if (total <= this.downloadStorePerUserMaxBytes) break;
        this.storedFiles.delete(file.id);
        await this.removeStoredFile(file);
        total -= file.bytes;
        logger.info("Download store evicted old user file", {
          userId,
          fileId: file.id,
          bytes: file.bytes,
          remainingUserBytes: total,
          maxUserBytes: this.downloadStorePerUserMaxBytes
        });
      }
    }
  }

  private async enforceGlobalDownloadStoreLimit(protectedFileIds: Set<string>) {
    let total = [...this.storedFiles.values()].reduce((sum, file) => sum + file.bytes, 0);
    if (total <= this.downloadStoreMaxBytes) {
      return;
    }

    const candidates = [...this.storedFiles.values()]
      .filter((file) => !protectedFileIds.has(file.id))
      .sort((left, right) => left.createdAt - right.createdAt);

    for (const file of candidates) {
      if (total <= this.downloadStoreMaxBytes) break;
      this.storedFiles.delete(file.id);
      await this.removeStoredFile(file);
      total -= file.bytes;
      logger.info("Download store evicted old global file", {
        fileId: file.id,
        ownerUserId: file.ownerUserId,
        bytes: file.bytes,
        remainingBytes: total,
        maxBytes: this.downloadStoreMaxBytes
      });
    }
  }

  private async createZipArchive(inputFiles: Array<{ path: string; archiveName: string }>, outputPath: string) {
    if (inputFiles.length === 0) return false;

    const stagingDir = join(this.downloadDir, `zip-stage-${randomId()}`);
    try {
      await mkdir(stagingDir, { recursive: true });
      for (const file of inputFiles) {
        const stagedPath = join(stagingDir, sanitizeFileName(file.archiveName) || basename(file.path));
        await cp(file.path, stagedPath, { force: true });
      }

      if (process.platform === "win32") {
        const command = `Compress-Archive -Path '${join(stagingDir, "*").replace(/'/g, "''")}' -DestinationPath '${outputPath.replace(/'/g, "''")}' -Force`;
        const proc = Bun.spawn({
          cmd: ["powershell", "-NoProfile", "-Command", command],
          stdout: "pipe",
          stderr: "pipe"
        });
        const code = await proc.exited;
        return code === 0;
      }

      const proc = Bun.spawn({
        cmd: ["zip", "-j", "-q", outputPath, ...inputFiles.map((f) => join(stagingDir, sanitizeFileName(f.archiveName) || basename(f.path)))],
        stdout: "pipe",
        stderr: "pipe"
      });
      const code = await proc.exited;
      return code === 0;
    } catch {
      return false;
    } finally {
      await rm(stagingDir, { recursive: true, force: true });
    }
  }

  private async validateTags(path: string, expected: { title: string; artist: string; album: string }) {
    const result = await this.runFfprobe([
      "-v", "error",
      "-show_entries", "format_tags=title,artist,album:stream_tags=title,artist,album",
      "-of", "default=noprint_wrappers=1",
      path
    ]);
    if (!result.ok) {
      throw new Error(`ffprobe tag validation failed: ${result.error}`);
    }

    const normalized = result.stdout.toLowerCase();
    if (!normalized.includes("title=") || !normalized.includes("artist=") || !normalized.includes("album=")) {
      throw new Error("Output file missing required metadata tags");
    }
  }

  private resolveTrackDurationSeconds(track: unknown) {
    const candidate = track as {
      durationMs?: number;
      duration?: number;
      durationSeconds?: number;
    };
    const durationMs = candidate.durationMs;
    if (typeof durationMs === "number" && Number.isFinite(durationMs) && durationMs > 0) {
      return durationMs / 1000;
    }

    const durationSeconds = candidate.durationSeconds;
    if (typeof durationSeconds === "number" && Number.isFinite(durationSeconds) && durationSeconds > 0) {
      return durationSeconds;
    }

    const duration = candidate.duration;
    if (typeof duration === "number" && Number.isFinite(duration) && duration > 0) {
      return duration > 1000 ? duration / 1000 : duration;
    }

    return null;
  }

  private resolveRemuxTimeoutMs(expectedDurationSeconds: number | null) {
    if (!expectedDurationSeconds || expectedDurationSeconds <= 0) {
      return this.ffmpegTimeoutMs;
    }

    const cachedRemuxBudgetMs = Math.ceil(expectedDurationSeconds * 100);
    return Math.min(this.ffmpegTimeoutMs, Math.max(20_000, cachedRemuxBudgetMs));
  }

  private async probeOutputFile(path: string): Promise<AudioProbeInfo> {
    const result = await this.runFfprobe([
      "-v", "error",
      "-select_streams", "a:0",
      "-show_entries", "stream=codec_name:format=duration",
      "-of", "default=noprint_wrappers=1:nokey=0",
      path
    ]);
    if (!result.ok) {
      throw new Error(`ffprobe output validation failed: ${result.error}`);
    }

    const lines = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    const durationLine = lines.find((line) => line.startsWith("duration="));
    const codecLine = lines.find((line) => line.startsWith("codec_name="));
    const durationValue = durationLine ? Number.parseFloat(durationLine.split("=")[1] ?? "") : Number.NaN;
    const codecValue = codecLine?.split("=")[1]?.trim().toLowerCase() ?? null;

    return {
      durationSeconds: Number.isFinite(durationValue) ? durationValue : null,
      codecName: codecValue && codecValue.length > 0 ? codecValue : null
    };
  }

  private async validateOutputIntegrity(path: string, expectedDurationSeconds: number | null) {
    const info = await this.probeOutputFile(path);
    if (!info.durationSeconds || info.durationSeconds < 20) {
      throw new Error(`Invalid output duration (${info.durationSeconds ?? 0}s)`);
    }

    if (expectedDurationSeconds && expectedDurationSeconds > 0) {
      const ratio = info.durationSeconds / expectedDurationSeconds;
      if (ratio < 0.9) {
        throw new Error(`Output appears truncated (${info.durationSeconds.toFixed(2)}s vs expected ${expectedDurationSeconds.toFixed(2)}s)`);
      }
    }
  }
}
