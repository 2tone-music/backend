import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { logger } from "../../../lib/logger";

type CachedHeaders = {
  contentType: string | null;
  cacheControl: string | null;
  acceptRanges: string | null;
  contentLength: number | null;
};

type CacheEntry = {
  key: string;
  filePath: string;
  size: number;
  lastAccessedAt: number;
  headers: CachedHeaders;
};

type CacheEntryMetadata = {
  headers: CachedHeaders;
  lastAccessedAt: number;
};

type CacheResult = {
  body: Uint8Array;
  headers: CachedHeaders;
  fromCache: boolean;
};

type PlaybackCacheFetcher = (url: string) => Promise<Response>;

export type PlaybackCacheStats = {
  entries: number;
  currentBytes: number;
  maxBytes: number;
  hits: number;
  misses: number;
  writes: number;
  evictions: number;
  inFlight: number;
};

type PersistedPlaybackCacheStats = Omit<PlaybackCacheStats, "entries" | "currentBytes" | "maxBytes" | "inFlight">;

function hashKey(value: string) {
  const hasher = new Bun.CryptoHasher("sha256");
  return hasher.update(value).digest("hex");
}

function encodeMetadata(metadata: CacheEntryMetadata) {
  return JSON.stringify(metadata);
}

function decodeMetadata(serialized: string | undefined): CacheEntryMetadata {
  if (!serialized) {
    return {
      headers: {
        contentType: null,
        cacheControl: null,
        acceptRanges: null,
        contentLength: null
      },
      lastAccessedAt: 0
    };
  }

  try {
    const parsed = JSON.parse(serialized) as Partial<CacheEntryMetadata>;
    return {
      headers: {
        contentType: parsed.headers?.contentType ?? null,
        cacheControl: parsed.headers?.cacheControl ?? null,
        acceptRanges: parsed.headers?.acceptRanges ?? null,
        contentLength: parsed.headers?.contentLength ?? null
      },
      lastAccessedAt: typeof parsed.lastAccessedAt === "number" ? parsed.lastAccessedAt : 0
    };
  } catch {
    return {
      headers: {
        contentType: null,
        cacheControl: null,
        acceptRanges: null,
        contentLength: null
      },
      lastAccessedAt: 0
    };
  }
}

export class PlaybackContentCache {
  private readonly dir: string;
  private readonly maxBytes: number;
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<CacheResult>>();
  private currentBytes = 0;
  private hits = 0;
  private misses = 0;
  private writes = 0;
  private evictions = 0;
  private readonly statsPath: string;
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  constructor(dir: string, maxBytes: number) {
    this.dir = resolve(dir);
    this.maxBytes = maxBytes;
    this.statsPath = join(this.dir, "stats.json");
  }

  async getOrFetch(url: string, fetcher?: PlaybackCacheFetcher, stableKey?: string): Promise<CacheResult> {
    await this.ensureInitialized();

    const keySource = stableKey ?? url;
    const key = hashKey(keySource);
    const existing = this.entries.get(key);
    if (existing) {
      this.hits += 1;
      existing.lastAccessedAt = Date.now();
      await this.persistEntryMetadata(existing);
      await this.persistStats();
      logger.debug("Playback cache hit", {
        key,
        size: existing.size
      });
      const body = await readFile(existing.filePath);
      return {
        body,
        headers: existing.headers,
        fromCache: true
      };
    }

    const pending = this.inFlight.get(key);
    if (pending) {
      logger.debug("Playback cache joined in-flight fetch", {
        key
      });
      return pending;
    }

    this.misses += 1;
    await this.persistStats();
    logger.debug("Playback cache miss", {
      key
    });

    const fetchPromise = this.fetchAndCache(url, key, fetcher, stableKey).finally(() => {
      this.inFlight.delete(key);
    });

    this.inFlight.set(key, fetchPromise);
    return fetchPromise;
  }

  async getStats(): Promise<PlaybackCacheStats> {
    await this.ensureInitialized();

    return {
      entries: this.entries.size,
      currentBytes: this.currentBytes,
      maxBytes: this.maxBytes,
      hits: this.hits,
      misses: this.misses,
      writes: this.writes,
      evictions: this.evictions,
      inFlight: this.inFlight.size
    };
  }

  private async ensureInitialized() {
    if (this.initialized) {
      return;
    }

    if (!this.initPromise) {
      this.initPromise = this.initialize();
    }

    await this.initPromise;
  }

  private async initialize() {
    await mkdir(this.dir, { recursive: true });
    await this.loadStats();
    const items = await readdir(this.dir);
    const bodyFiles = items.filter((item) => item.endsWith(".bin"));

    for (const fileName of bodyFiles) {
      const key = basename(fileName, ".bin");
      const filePath = join(this.dir, fileName);
      const metaPath = this.metaPathFor(key);

      try {
        const [fileStats, metaBody] = await Promise.all([
          stat(filePath),
          readFile(metaPath, "utf8")
        ]);

        const metadata = decodeMetadata(metaBody);
        const entry: CacheEntry = {
          key,
          filePath,
          size: fileStats.size,
          lastAccessedAt: metadata.lastAccessedAt || fileStats.mtimeMs,
          headers: metadata.headers
        };

        this.entries.set(key, entry);
        this.currentBytes += entry.size;
      } catch {
        await rm(filePath, { force: true }).catch(() => undefined);
        await rm(metaPath, { force: true }).catch(() => undefined);
      }
    }

    await this.evictIfNeeded();
    this.initialized = true;
  }

  private async fetchAndCache(url: string, key: string, fetcher?: PlaybackCacheFetcher, stableKey?: string): Promise<CacheResult> {
    logger.debug("Playback cache upstream fetch start", {
      key
    });
    const response = fetcher
      ? await fetcher(url)
      : await fetch(url);

    if (!response.ok) {
      const text = await response.text();
      throw new Error(`Failed to fetch playback content: ${response.status} ${response.statusText} - ${text}`);
    }

    const body = new Uint8Array(await response.arrayBuffer());
    const headers: CachedHeaders = {
      contentType: response.headers.get("content-type"),
      cacheControl: response.headers.get("cache-control"),
      acceptRanges: response.headers.get("accept-ranges"),
      contentLength: body.byteLength
    };

    const filePath = this.dataPathFor(key);
    const entry: CacheEntry = {
      key,
      filePath,
      size: body.byteLength,
      lastAccessedAt: Date.now(),
      headers
    };

    await writeFile(filePath, body);
    await this.persistEntryMetadata(entry);

    this.entries.set(key, entry);
    this.currentBytes += entry.size;
    this.writes += 1;
    await this.evictIfNeeded();
    await this.persistStats();
    logger.debug("Playback cache stored", {
      key,
      size: body.byteLength,
      contentType: headers.contentType
    });

    return {
      body,
      headers,
      fromCache: false
    };
  }

  private async evictIfNeeded() {
    if (this.currentBytes <= this.maxBytes) {
      return;
    }

    const candidates = [...this.entries.values()].sort((left, right) => left.lastAccessedAt - right.lastAccessedAt);

    for (const entry of candidates) {
      if (this.currentBytes <= this.maxBytes) {
        break;
      }

      await rm(entry.filePath, { force: true });
      await rm(this.metaPathFor(entry.key), { force: true }).catch(() => undefined);
      this.entries.delete(entry.key);
      this.currentBytes -= entry.size;
      this.evictions += 1;
      logger.debug("Playback cache evicted", {
        key: entry.key,
        size: entry.size,
        currentBytes: this.currentBytes
      });
    }

    await this.persistStats();
  }

  private async loadStats() {
    try {
      const raw = await readFile(this.statsPath, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistedPlaybackCacheStats>;
      this.hits = parsed.hits ?? 0;
      this.misses = parsed.misses ?? 0;
      this.writes = parsed.writes ?? 0;
      this.evictions = parsed.evictions ?? 0;
    } catch {
      this.hits = 0;
      this.misses = 0;
      this.writes = 0;
      this.evictions = 0;
    }
  }

  private async persistStats() {
    const stats: PersistedPlaybackCacheStats = {
      hits: this.hits,
      misses: this.misses,
      writes: this.writes,
      evictions: this.evictions
    };

    await writeFile(this.statsPath, JSON.stringify(stats));
  }

  private async persistEntryMetadata(entry: CacheEntry) {
    await writeFile(this.metaPathFor(entry.key), encodeMetadata({
      headers: entry.headers,
      lastAccessedAt: entry.lastAccessedAt
    }));
  }

  private dataPathFor(key: string) {
    return join(this.dir, `${key}.bin`);
  }

  private metaPathFor(key: string) {
    return join(this.dir, `${key}.meta.json`);
  }
}
