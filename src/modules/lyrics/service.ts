import type { ProviderRegistry } from "../../providers/registry";
import type { ProviderName } from "../../providers/types";
import type { TrackDetail, TrackLyrics } from "../../types/media";
import { fetchLrclibLyrics } from "./lrclib";

const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const NEGATIVE_CACHE_TTL_MS = 60 * 60 * 1000;

type CacheEntry = {
  value: TrackLyrics | null;
  expiresAt: number;
};

const lyricsCache = new Map<string, CacheEntry>();

function isUnsupportedOperationError(error: unknown): boolean {
  return error instanceof Error && error.name.includes("UnsupportedCatalogOperationError");
}

function hasContent(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

async function resolveLyrics(registry: ProviderRegistry, provider: ProviderName, trackId: string): Promise<TrackLyrics | null> {
  const client = registry.getCatalogClient(provider);

  let providerLyrics: TrackLyrics | null = null;
  try {
    providerLyrics = await client.getTrackLyrics(trackId);
  } catch (error) {
    if (!isUnsupportedOperationError(error)) {
      throw error;
    }
  }

  if (providerLyrics && hasContent(providerLyrics.subtitles)) {
    return { ...providerLyrics, source: "provider", synced: true };
  }

  let track: TrackDetail | null = null;
  try {
    track = await client.getTrack(trackId);
  } catch {
    track = null;
  }

  const artistNames = track?.artists?.map((artist) => artist.name).filter(Boolean) ?? [];
  const lrclib = track
    ? await fetchLrclibLyrics({
        trackName: track.title,
        artistNames,
        albumName: track.album?.title,
        durationSec: track.durationMs !== undefined ? track.durationMs / 1000 : undefined
      })
    : null;

  if (lrclib?.syncedLyrics) {
    return {
      trackId,
      text: lrclib.plainLyrics ?? "",
      subtitles: lrclib.syncedLyrics,
      source: "lrclib",
      synced: true
    };
  }

  if (providerLyrics && hasContent(providerLyrics.text)) {
    return { ...providerLyrics, source: "provider", synced: false };
  }

  if (lrclib?.plainLyrics) {
    return {
      trackId,
      text: lrclib.plainLyrics,
      source: "lrclib",
      synced: false
    };
  }

  return null;
}

export async function getLyricsWithFallback(
  registry: ProviderRegistry,
  provider: ProviderName,
  trackId: string
): Promise<TrackLyrics | null> {
  const cacheKey = `${provider}:${trackId}`;
  const cached = lyricsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  const value = await resolveLyrics(registry, provider, trackId);
  if (lyricsCache.size >= 1000) {
    const oldestKey = lyricsCache.keys().next().value;
    if (oldestKey !== undefined) {
      lyricsCache.delete(oldestKey);
    }
  }
  lyricsCache.set(cacheKey, {
    value,
    expiresAt: Date.now() + (value ? CACHE_TTL_MS : NEGATIVE_CACHE_TTL_MS)
  });

  return value;
}
