import { readCsvEnv, readPositiveIntEnv } from "./env";

export type RuntimeConfig = {
  apiVersion: string;
  countryCode: string;
  devMode: boolean;
  port: number;
  host: string;
  playbackAccountConcurrencyPerAccount: number;
  playbackAccountIdleSeconds: number;
  playbackCacheDir: string;
  playbackCacheMaxBytes: number;
  downloadStoreMaxBytes: number;
  downloadStorePerUserMaxBytes: number;
  downloadFfmpegTimeoutSeconds: number;
  downloadFfprobeTimeoutSeconds: number;
  playbackAccountQueueTimeoutSeconds: number;
  playbackManifestCacheTtlSeconds: number;
  playbackPrefetchSegments: number;
  playbackLeaseGraceSeconds: number;
  playbackLeaseTtlSeconds: number;
  playbackWarmupJitterMinMs: number;
  playbackWarmupJitterMaxMs: number;
  corsAllowedBrowserOriginSuffixes: string[];
  publicBaseUrl?: string;
  cdnRootDir: string;
  cdnBaseUrl: string;
};

export const runtimeConfig: RuntimeConfig = {
  apiVersion: "1.0.0",
  countryCode: process.env.COUNTRY_CODE ?? "US",
  devMode: process.env.NODE_ENV !== "production",
  port: readPositiveIntEnv("PORT", 4000),
  host: process.env.HOST ?? "0.0.0.0",
  playbackAccountConcurrencyPerAccount: readPositiveIntEnv("PLAYBACK_ACCOUNT_CONCURRENCY_PER_ACCOUNT", 1),
  playbackAccountIdleSeconds: readPositiveIntEnv("PLAYBACK_ACCOUNT_IDLE_SECONDS", 30),
  playbackCacheDir: process.env.PLAYBACK_CACHE_DIR ?? "./cache/audio",
  playbackCacheMaxBytes: readPositiveIntEnv("PLAYBACK_CACHE_MAX_BYTES", 32212254720),
  downloadStoreMaxBytes: readPositiveIntEnv("DOWNLOAD_STORE_MAX_BYTES", readPositiveIntEnv("PLAYBACK_CACHE_MAX_BYTES", 32212254720)),
  downloadStorePerUserMaxBytes: readPositiveIntEnv("DOWNLOAD_STORE_PER_USER_MAX_BYTES", 10737418240),
  downloadFfmpegTimeoutSeconds: readPositiveIntEnv("DOWNLOAD_FFMPEG_TIMEOUT_SECONDS", 600),
  downloadFfprobeTimeoutSeconds: readPositiveIntEnv("DOWNLOAD_FFPROBE_TIMEOUT_SECONDS", 120),
  playbackAccountQueueTimeoutSeconds: readPositiveIntEnv("PLAYBACK_ACCOUNT_QUEUE_TIMEOUT_SECONDS", 30),
  playbackManifestCacheTtlSeconds: readPositiveIntEnv("PLAYBACK_MANIFEST_CACHE_TTL_SECONDS", 1800),
  playbackPrefetchSegments: readPositiveIntEnv("PLAYBACK_PREFETCH_SEGMENTS", 3, 0),
  playbackLeaseGraceSeconds: readPositiveIntEnv("PLAYBACK_LEASE_GRACE_SECONDS", 1800, 0),
  playbackLeaseTtlSeconds: readPositiveIntEnv("PLAYBACK_LEASE_TTL_SECONDS", 7200),
  playbackWarmupJitterMinMs: readPositiveIntEnv("PLAYBACK_WARMUP_JITTER_MIN_MS", 25, 0),
  playbackWarmupJitterMaxMs: readPositiveIntEnv("PLAYBACK_WARMUP_JITTER_MAX_MS", 100, 0),
  corsAllowedBrowserOriginSuffixes: readCsvEnv("CORS_ALLOWED_BROWSER_ORIGIN_SUFFIXES", ["2tone.xyz"]),
  publicBaseUrl: process.env.PUBLIC_BASE_URL?.trim() || undefined,
  cdnRootDir: process.env.CDN_ROOT_DIR?.trim() || "./cache/cdn",
  cdnBaseUrl: (process.env.CDN_BASE_URL?.trim() || "http://localhost:4000").replace(/\/+$/, "")
};
