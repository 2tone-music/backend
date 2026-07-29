const LRCLIB_BASE_URL = "https://lrclib.net/api";
const LRCLIB_USER_AGENT = "2tone (https://2tone.xyz)";
const LRCLIB_TIMEOUT_MS = 8000;
const DURATION_TOLERANCE_SEC = 3;

export type LrclibLyrics = {
  plainLyrics: string | null;
  syncedLyrics: string | null;
};

export type LrclibQuery = {
  trackName: string;
  artistNames: string[];
  albumName?: string;
  durationSec?: number;
};

type LrclibRecord = {
  trackName?: string;
  artistName?: string;
  duration?: number;
  instrumental?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
};

async function lrclibGet(path: string, params: Record<string, string>): Promise<unknown | null> {
  const url = new URL(`${LRCLIB_BASE_URL}${path}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }

  const response = await fetch(url, {
    headers: { "User-Agent": LRCLIB_USER_AGENT },
    signal: AbortSignal.timeout(LRCLIB_TIMEOUT_MS)
  });

  if (!response.ok) {
    return null;
  }

  return response.json();
}

function toLyrics(record: LrclibRecord | null | undefined): LrclibLyrics | null {
  if (!record || record.instrumental) {
    return null;
  }

  const plainLyrics = record.plainLyrics?.trim() || null;
  const syncedLyrics = record.syncedLyrics?.trim() || null;

  if (!plainLyrics && !syncedLyrics) {
    return null;
  }

  return { plainLyrics, syncedLyrics };
}

function pickSearchHit(records: LrclibRecord[], durationSec?: number): LrclibRecord | null {
  const withinDuration = durationSec === undefined
    ? records
    : records.filter((record) => record.duration !== undefined && Math.abs(record.duration - durationSec) <= DURATION_TOLERANCE_SEC);

  const candidates = withinDuration.length > 0 ? withinDuration : records;
  return candidates.find((record) => record.syncedLyrics) ?? candidates[0] ?? null;
}

function searchParamAttempts(query: LrclibQuery): Record<string, string>[] {
  const joined = query.artistNames.join(", ");
  const primary = query.artistNames[0] ?? "";
  const attempts: Record<string, string>[] = [
    { track_name: query.trackName, artist_name: joined }
  ];

  if (primary && primary !== joined) {
    attempts.push({ track_name: query.trackName, artist_name: primary });
  }

  attempts.push({ q: `${query.trackName} ${primary}`.trim() });
  return attempts;
}

export async function fetchLrclibLyrics(query: LrclibQuery): Promise<LrclibLyrics | null> {
  if (!query.trackName || query.artistNames.length === 0) {
    return null;
  }

  try {
    let plainFallback: LrclibLyrics | null = null;

    if (query.albumName && query.durationSec !== undefined) {
      const exact = await lrclibGet("/get", {
        track_name: query.trackName,
        artist_name: query.artistNames.join(", "),
        album_name: query.albumName,
        duration: String(Math.round(query.durationSec))
      });
      const exactLyrics = toLyrics(exact as LrclibRecord | null);
      if (exactLyrics?.syncedLyrics) {
        return exactLyrics;
      }
      plainFallback = exactLyrics;
    }

    for (const params of searchParamAttempts(query)) {
      const results = await lrclibGet("/search", params);
      if (!Array.isArray(results)) {
        continue;
      }

      const lyrics = toLyrics(pickSearchHit(results as LrclibRecord[], query.durationSec));
      if (lyrics?.syncedLyrics) {
        return lyrics;
      }

      plainFallback ??= lyrics;
    }

    return plainFallback;
  } catch {
    return null;
  }
}
