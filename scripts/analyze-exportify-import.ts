import { readFileSync, writeFileSync } from "node:fs";
import { soundCloudConfig } from "../src/config/soundcloud";
import { TidalBrowseAuthService, TidalClient, TidalHttpClient } from "../src/providers/tidal";
import { SoundCloudClient, SoundCloudHttpClient } from "../src/providers/soundcloud";
import {
  getTidalIncludedIndex,
  getTidalSearchResultsAlbumResources,
  getTidalSearchResultsArtistResources,
  getTidalSearchResultsTrackResources,
  mapTidalAlbumResource,
  mapTidalArtistResource,
  mapTidalTrackResource
} from "../src/providers/tidal/mappers";
import type { TidalAuthService } from "../src/providers/tidal";
import type { TidalSearchResultsResponse } from "../src/providers/tidal/types";
import type { AlbumSummary, ArtistSummary, TrackSummary } from "../src/types/media";

type Options = {
  csvPath: string;
  rps: number;
  concurrency: number;
  limit?: number;
  alternatives: number;
  countryCode?: string;
  explicit: boolean;
  progressEvery: number;
  isrcQuery: boolean;
  retries: number;
  hydrateCandidates: number;
  debugHttp: boolean;
  hydrateMatches: boolean;
  albumCandidates: number;
  artistCandidates: number;
  artistTrackPages: number;
  artistAlbumPages: number;
  soundCloudFallback: boolean;
  soundCloudLimit: number;
  rowIndices?: Set<number>;
  summaryOnly: boolean;
  isrcBatchSize: number;
  isrcOnly: boolean;
  mappedOutput?: string;
  mappedFormat: "tracks" | "playlist-add" | "liked";
};

type ExportifyRow = {
  index: number;
  trackUri: string;
  trackName: string;
  artistNames: string;
  albumName: string;
  albumReleaseDate: string;
  durationMs?: number;
  explicit?: boolean;
  popularity?: number;
  isrc: string;
  addedAt: string;
};

type Candidate = {
  track: TrackSummary;
  score: number;
  reasons: string[];
};

type SearchResult = {
  tracks: TrackSummary[];
  albums: AlbumSummary[];
  artists: ArtistSummary[];
};

type TidalTracksResponse = {
  data?: unknown;
  included?: Parameters<typeof getTidalIncludedIndex>[0]["included"];
};

type CandidateSources = {
  candidates: Candidate[];
  albums: AlbumSummary[];
  artists: ArtistSummary[];
};

type MatchResult = {
  row: ExportifyRow;
  query: string;
  matched?: Candidate;
  soundCloudAlternative?: Candidate;
  alternatives: Candidate[];
  error?: string;
};

type CatalogClients = {
  tidal: {
    http: TidalHttpClient;
    catalog: TidalClient;
  };
  soundcloud?: SoundCloudClient;
};

type IsrcCandidates = Map<string, TrackSummary[]>;

function parseOptions(argv: string[]): Options {
  const csvPath = argv.find((arg) => !arg.startsWith("--"));
  if (!csvPath) {
    throw new Error("Usage: bun run scripts/analyze-exportify-import.ts <exportify.csv> [--rps=500] [--concurrency=100] [--limit=100] [--alternatives=5]");
  }

  const numberOption = (name: string, fallback: number) => {
    const raw = argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`Invalid --${name}: ${raw}`);
    }
    return parsed;
  };

  const limitRaw = argv.find((arg) => arg.startsWith("--limit="))?.slice("--limit=".length);
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
  if (limitRaw && (!Number.isFinite(limit) || limit! <= 0)) {
    throw new Error(`Invalid --limit: ${limitRaw}`);
  }
  const rowsRaw = argv.find((arg) => arg.startsWith("--rows="))?.slice("--rows=".length);
  const rowIndices = rowsRaw
    ? new Set(rowsRaw.split(",").map((value) => Number.parseInt(value.trim(), 10)))
    : undefined;
  if (rowIndices && [...rowIndices].some((value) => !Number.isFinite(value) || value <= 0)) {
    throw new Error(`Invalid --rows: ${rowsRaw}`);
  }

  const knownOptions = new Set([
    "--clean",
    "--debug-http",
    "--fast",
    "--isrc-only",
    "--isrc-query",
    "--no-hydrate-matches",
    "--soundcloud-fallback",
    "--summary-only"
  ]);
  const knownPrefixes = [
    "--alternatives=",
    "--album-candidates=",
    "--artist-album-pages=",
    "--artist-candidates=",
    "--artist-track-pages=",
    "--concurrency=",
    "--country=",
    "--hydrate-candidates=",
    "--isrc-batch-size=",
    "--limit=",
    "--mapped-format=",
    "--mapped-output=",
    "--progress-every=",
    "--retries=",
    "--rows=",
    "--rps=",
    "--soundcloud-limit="
  ];
  for (const arg of argv) {
    if (!arg.startsWith("--")) {
      continue;
    }

    if (!knownOptions.has(arg) && !knownPrefixes.some((prefix) => arg.startsWith(prefix))) {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const mappedFormat = argv.find((arg) => arg.startsWith("--mapped-format="))?.slice("--mapped-format=".length) ?? "tracks";
  if (mappedFormat !== "tracks" && mappedFormat !== "playlist-add" && mappedFormat !== "liked") {
    throw new Error(`Invalid --mapped-format: ${mappedFormat}`);
  }

  return {
    csvPath,
    rps: numberOption("rps", 500),
    concurrency: numberOption("concurrency", 100),
    limit,
    alternatives: numberOption("alternatives", 5),
    countryCode: argv.find((arg) => arg.startsWith("--country="))?.slice("--country=".length),
    explicit: !argv.includes("--clean"),
    progressEvery: numberOption("progress-every", 100),
    isrcQuery: argv.includes("--isrc-query"),
    retries: numberOption("retries", 2),
    hydrateCandidates: argv.includes("--fast") ? 0 : numberOption("hydrate-candidates", 3),
    debugHttp: argv.includes("--debug-http"),
    hydrateMatches: !argv.includes("--no-hydrate-matches"),
    albumCandidates: argv.includes("--fast") ? 0 : numberOption("album-candidates", 3),
    artistCandidates: argv.includes("--fast") ? 0 : numberOption("artist-candidates", 5),
    artistTrackPages: argv.includes("--fast") ? 0 : numberOption("artist-track-pages", 4),
    artistAlbumPages: argv.includes("--fast") ? 0 : numberOption("artist-album-pages", 3),
    soundCloudFallback: argv.includes("--soundcloud-fallback"),
    soundCloudLimit: numberOption("soundcloud-limit", 10),
    rowIndices,
    summaryOnly: argv.includes("--summary-only"),
    isrcBatchSize: numberOption("isrc-batch-size", 20),
    isrcOnly: argv.includes("--isrc-only"),
    mappedOutput: argv.find((arg) => arg.startsWith("--mapped-output="))?.slice("--mapped-output=".length),
    mappedFormat
  };
}

function parseCsv(content: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;

  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    const next = content[index + 1];

    if (quoted) {
      if (char === "\"" && next === "\"") {
        field += "\"";
        index += 1;
      } else if (char === "\"") {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }

    if (char === "\"") {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function getRequired(headers: Map<string, number>, row: string[], name: string) {
  const index = headers.get(name);
  return index === undefined ? "" : row[index]?.trim() ?? "";
}

function parseOptionalNumber(value: string) {
  if (!value) return undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function parseOptionalBoolean(value: string) {
  if (!value) return undefined;
  if (value.toLowerCase() === "true") return true;
  if (value.toLowerCase() === "false") return false;
  return undefined;
}

function parseExportifyRows(content: string): ExportifyRow[] {
  const [headerRow, ...dataRows] = parseCsv(content);
  if (!headerRow) {
    throw new Error("CSV is empty");
  }

  const headers = new Map(headerRow.map((header, index) => [header.trim(), index]));
  for (const required of ["Track URI", "Track Name", "Artist Name(s)", "Album Name", "Track Duration (ms)", "ISRC"]) {
    if (!headers.has(required)) {
      throw new Error(`CSV is missing required Exportify column: ${required}`);
    }
  }

  return dataRows
    .map((row, index) => ({
      index: index + 1,
      trackUri: cleanExportifyText(getRequired(headers, row, "Track URI")),
      trackName: cleanExportifyText(getRequired(headers, row, "Track Name")),
      artistNames: cleanExportifyText(getRequired(headers, row, "Artist Name(s)")),
      albumName: cleanExportifyText(getRequired(headers, row, "Album Name")),
      albumReleaseDate: getRequired(headers, row, "Album Release Date"),
      durationMs: parseOptionalNumber(getRequired(headers, row, "Track Duration (ms)")),
      explicit: parseOptionalBoolean(getRequired(headers, row, "Explicit")),
      popularity: parseOptionalNumber(getRequired(headers, row, "Popularity")),
      isrc: getRequired(headers, row, "ISRC").toUpperCase(),
      addedAt: getRequired(headers, row, "Added At")
    }))
    .filter((row) => row.trackName || row.artistNames || row.isrc);
}

function cleanExportifyText(value: string) {
  return value
    .replace(/\\,/g, ",")
    .replace(/\\([\\'"])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function normalize(value: string | undefined) {
  return (value ?? "")
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/['"`]/g, "")
    .replace(/\b(remaster(?:ed)?|explicit|clean|mono|stereo)\b/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function stripVersion(value: string) {
  return value
    .replace(/\s*[\[(].*?(remaster(?:ed)?|version|edit|mix|live|mono|stereo|explicit|clean).*?[\])]\s*/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitArtists(value: string) {
  return value
    .split(/\s*(?:,|;|&|\band\b|\bfeat\b|\bfeaturing\b|\bx\b)\s*/i)
    .map((artist) => normalize(artist))
    .filter(Boolean);
}

function firstArtistName(value: string) {
  return value.split(",")[0]?.trim() ?? value.trim();
}

function includesOrEquals(left: string, right: string) {
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}

function scoreCandidate(row: ExportifyRow, track: TrackSummary): Candidate {
  const reasons: string[] = [];
  let score = 0;
  const rowTitle = normalize(row.trackName);
  const rowTitleStripped = normalize(stripVersion(row.trackName));
  const trackTitle = normalize(track.title);
  const rowAlbum = normalize(row.albumName);
  const trackAlbum = normalize(track.album?.title);
  const rowArtists = splitArtists(row.artistNames);
  const trackArtists = (track.artists ?? []).map((artist) => normalize(artist.name)).filter(Boolean);

  if (row.isrc && track.isrc?.toUpperCase() === row.isrc) {
    score += 1000;
    reasons.push("isrc");
  }

  if (trackTitle === rowTitle) {
    score += 220;
    reasons.push("title-exact");
  } else if (rowTitleStripped && trackTitle === rowTitleStripped) {
    score += 190;
    reasons.push("title-version-stripped");
  } else if (includesOrEquals(trackTitle, rowTitleStripped || rowTitle)) {
    score += 120;
    reasons.push("title-close");
  }

  const artistMatches = rowArtists.filter((artist) =>
    trackArtists.some((candidateArtist) => includesOrEquals(candidateArtist, artist))
  ).length;
  if (artistMatches > 0) {
    score += Math.min(220, artistMatches * 120);
    reasons.push(`artist:${artistMatches}`);
  }

  if (rowAlbum && trackAlbum) {
    if (rowAlbum === trackAlbum) {
      score += 140;
      reasons.push("album-exact");
    } else if (includesOrEquals(trackAlbum, rowAlbum)) {
      score += 80;
      reasons.push("album-close");
    }
  }

  if (row.durationMs && track.durationMs) {
    const delta = Math.abs(row.durationMs - track.durationMs);
    if (delta <= 1500) {
      score += 100;
      reasons.push("duration-exact");
    } else if (delta <= 5000) {
      score += 60;
      reasons.push("duration-close");
    } else if (delta > 30000) {
      score -= 80;
      reasons.push("duration-far");
    }
  }

  if (row.explicit !== undefined && track.explicit === row.explicit) {
    score += 15;
    reasons.push("explicit");
  }

  if (row.albumReleaseDate && track.releaseDate?.startsWith(row.albumReleaseDate.slice(0, 4))) {
    score += 20;
    reasons.push("release-year");
  }

  return { track, score, reasons };
}

function scoreAlbum(row: ExportifyRow, album: AlbumSummary) {
  let score = 0;
  const reasons: string[] = [];
  const rowAlbum = normalize(row.albumName);
  const albumTitle = normalize(album.title);
  const rowArtists = splitArtists(row.artistNames);
  const albumArtists = (album.artists ?? []).map((artist) => normalize(artist.name)).filter(Boolean);

  if (rowAlbum && albumTitle) {
    if (rowAlbum === albumTitle) {
      score += 220;
      reasons.push("album-exact");
    } else if (includesOrEquals(albumTitle, rowAlbum)) {
      score += 120;
      reasons.push("album-close");
    }
  }

  const artistMatches = rowArtists.filter((artist) =>
    albumArtists.some((candidateArtist) => includesOrEquals(candidateArtist, artist))
  ).length;
  if (artistMatches > 0) {
    score += Math.min(180, artistMatches * 100);
    reasons.push(`artist:${artistMatches}`);
  }

  if (row.albumReleaseDate && album.releaseDate?.startsWith(row.albumReleaseDate.slice(0, 4))) {
    score += 30;
    reasons.push("release-year");
  }

  return { album, score, reasons };
}

function isConfident(candidate: Candidate | undefined) {
  if (!candidate) return false;
  if (candidate.reasons.includes("isrc")) return true;
  const hasTitle = candidate.reasons.some((reason) => reason.startsWith("title-"));
  const hasArtist = candidate.reasons.some((reason) => reason.startsWith("artist:"));
  return candidate.score >= 320 && hasTitle && hasArtist;
}

function isSoundCloudAlternative(row: ExportifyRow, candidate: Candidate | undefined) {
  if (!candidate) return false;
  if (candidate.reasons.includes("isrc")) return true;
  if (row.isrc && candidate.track.isrc && candidate.track.isrc.toUpperCase() !== row.isrc) return false;
  const hasTitle = candidate.reasons.some((reason) => reason === "title-exact" || reason === "title-version-stripped");
  const hasArtist = candidate.reasons.some((reason) => reason.startsWith("artist:"));
  const hasDuration = candidate.reasons.some((reason) => reason === "duration-exact" || reason === "duration-close");
  return candidate.score >= 380 && hasTitle && hasArtist && hasDuration;
}

function needsReview(candidate: Candidate | undefined) {
  if (!candidate || isConfident(candidate)) return false;
  const hasTitle = candidate.reasons.some((reason) => reason.startsWith("title-"));
  const hasDuration = candidate.reasons.some((reason) => reason === "duration-exact" || reason === "duration-close");
  const hasAlbum = candidate.reasons.some((reason) => reason === "album-exact" || reason === "album-close");
  return candidate.score >= 300 || (candidate.score >= 260 && hasTitle && (hasDuration || hasAlbum));
}

function hasIsrcCandidate(candidates: Candidate[]) {
  return candidates.some((candidate) => candidate.reasons.includes("isrc"));
}

function addScoredTracks(
  row: ExportifyRow,
  candidates: Candidate[],
  tracks: TrackSummary[],
  limit = tracks.length
) {
  candidates.push(...tracks.slice(0, limit).map((track) => scoreCandidate(row, track)));
}

function addSearchResult(
  row: ExportifyRow,
  sources: CandidateSources,
  result: SearchResult,
  limits = { tracks: 10, albums: 5, artists: 5 }
) {
  addScoredTracks(row, sources.candidates, result.tracks, limits.tracks);
  sources.albums.push(...result.albums.slice(0, limits.albums));
  sources.artists.push(...result.artists.slice(0, limits.artists));
}

function rankCandidates(candidates: Candidate[]) {
  const deduped = new Map<string, Candidate>();
  for (const candidate of candidates) {
    const id = candidate.track.ref.id;
    const existing = deduped.get(id);
    if (!existing || candidate.score > existing.score) {
      deduped.set(id, candidate);
    }
  }

  return [...deduped.values()].sort((left, right) => right.score - left.score);
}

function formatTrack(track: TrackSummary) {
  const artists = track.artists?.map((artist) => artist.name).join(", ") || "unknown artist";
  const album = track.album?.title ? ` | ${track.album.title}` : "";
  const isrc = track.isrc ? ` | ISRC ${track.isrc}` : "";
  return `${track.ref.provider}:${track.ref.id} | ${track.title} - ${artists}${album}${isrc}`;
}

function toMappedTrackExport(result: MatchResult) {
  const track = result.matched!.track;
  return {
    rowIndex: result.row.index,
    source: {
      trackUri: result.row.trackUri,
      trackName: result.row.trackName,
      artistNames: result.row.artistNames,
      albumName: result.row.albumName,
      isrc: result.row.isrc,
      addedAt: result.row.addedAt
    },
    match: {
      score: result.matched!.score,
      reasons: result.matched!.reasons
    },
    track
  };
}

function mappedExportPayload(results: MatchResult[], options: Options) {
  const matched = results.filter((result) => result.matched);

  if (options.mappedFormat === "tracks") {
    return matched.map((result) => toMappedTrackExport(result));
  }

  if (options.mappedFormat === "playlist-add") {
    return matched.map((result, index) => ({
      track: result.matched!.track,
      position: index + 1
    }));
  }

  return matched.map((result) => ({
    provider: result.matched!.track.ref.provider,
    trackId: result.matched!.track.ref.id,
    track: result.matched!.track,
    likedAt: result.row.addedAt || new Date().toISOString()
  }));
}

function writeMappedOutput(results: MatchResult[], options: Options) {
  if (!options.mappedOutput) {
    return;
  }

  writeFileSync(
    options.mappedOutput,
    `${JSON.stringify(mappedExportPayload(results, options), null, 2)}\n`
  );
}

class RateGate {
  private nextAt = 0;

  constructor(private readonly rps: number) {}

  async wait() {
    const spacingMs = 1000 / this.rps;
    const now = performance.now();
    const scheduled = Math.max(now, this.nextAt);
    this.nextAt = scheduled + spacingMs;
    const delay = scheduled - now;
    if (delay > 0) {
      await Bun.sleep(delay);
    }
  }
}

function createCatalogClients(options: Options): CatalogClients {
  const browseAuth = new TidalBrowseAuthService();
  const accountAuth = {
    getAccountAccess: async () => {
      throw new Error("Account auth is unavailable in Exportify analysis mode");
    }
  } as unknown as TidalAuthService;
  const http = new TidalHttpClient(accountAuth, browseAuth);
  const clients: CatalogClients = {
    tidal: {
      http,
      catalog: new TidalClient(http)
    }
  };

  if (options.soundCloudFallback) {
    clients.soundcloud = new SoundCloudClient(new SoundCloudHttpClient(soundCloudConfig));
  }

  return clients;
}

function buildQuery(row: ExportifyRow) {
  const firstArtist = firstArtistName(row.artistNames);
  return [row.trackName, firstArtist].filter(Boolean).join(" ");
}

function buildAlbumQuery(row: ExportifyRow) {
  const firstArtist = firstArtistName(row.artistNames);
  return [row.albumName, firstArtist].filter(Boolean).join(" ");
}

function buildTrackQueries(row: ExportifyRow, options: Options) {
  const firstArtist = firstArtistName(row.artistNames);
  return [...new Set([
    options.isrcQuery ? row.isrc : "",
    buildQuery(row),
    [stripVersion(row.trackName), firstArtist].filter(Boolean).join(" "),
    [row.trackName, row.albumName].filter(Boolean).join(" ")
  ].filter((query) => query.trim().length > 0))];
}

function scoreArtist(row: ExportifyRow, artist: ArtistSummary) {
  const rowArtists = splitArtists(row.artistNames);
  const artistName = normalize(artist.name);
  const matched = rowArtists.some((rowArtist) => includesOrEquals(artistName, rowArtist));
  return matched ? 100 : 0;
}

async function searchTracksRaw(client: TidalHttpClient, query: string, options: Options): Promise<SearchResult> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    try {
      const response = await client.get<TidalSearchResultsResponse>(
        `searchResults/${encodeURIComponent(query)}`,
        {
          explicitFilter: options.explicit ? "INCLUDE" : "EXCLUDE",
          countryCode: options.countryCode,
          include: ["topHits", "tracks", "albums", "artists"]
        },
        { auth: "browse" }
      );

      const index = getTidalIncludedIndex(response as { included?: Parameters<typeof getTidalIncludedIndex>[0]["included"] });
      return {
        tracks: getTidalSearchResultsTrackResources(response).map((resource) => mapTidalTrackResource(resource, index)),
        albums: getTidalSearchResultsAlbumResources(response).map((resource) => mapTidalAlbumResource(resource, index)),
        artists: getTidalSearchResultsArtistResources(response).map((resource) => mapTidalArtistResource(resource, index))
      };
    } catch (error) {
      lastError = error;
      if (attempt < options.retries) {
        await Bun.sleep(250 * (attempt + 1));
      }
    }
  }

  throw lastError;
}

async function fetchTracksByIsrcBatch(
  client: TidalHttpClient,
  isrcs: string[],
  options: Options
): Promise<TrackSummary[]> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= options.retries; attempt += 1) {
    try {
      const response = await client.get<TidalTracksResponse>(
        "tracks",
        {
          countryCode: options.countryCode,
          include: ["artists", "albums", "albums.coverArt"],
          "filter[isrc]": isrcs
        },
        { auth: "browse" }
      );

      const resources = Array.isArray(response.data)
        ? response.data.filter((resource): resource is Parameters<typeof mapTidalTrackResource>[0] =>
          Boolean(resource) && typeof resource === "object" && (resource as { type?: unknown }).type === "tracks"
        )
        : [];
      const index = getTidalIncludedIndex(response as { included?: Parameters<typeof getTidalIncludedIndex>[0]["included"] });
      return resources.map((resource) => mapTidalTrackResource(resource, index));
    } catch (error) {
      lastError = error;
      if (attempt < options.retries) {
        await Bun.sleep(250 * (attempt + 1));
      }
    }
  }

  throw lastError;
}

async function fetchIsrcCandidates(
  clients: CatalogClients,
  gate: RateGate,
  options: Options,
  rows: ExportifyRow[]
): Promise<IsrcCandidates> {
  const uniqueIsrcs = [...new Set(rows.map((row) => row.isrc).filter(Boolean))];
  const candidates: IsrcCandidates = new Map();
  if (uniqueIsrcs.length === 0 || options.isrcBatchSize <= 0) {
    return candidates;
  }

  const batches: string[][] = [];
  for (let index = 0; index < uniqueIsrcs.length; index += options.isrcBatchSize) {
    batches.push(uniqueIsrcs.slice(index, index + options.isrcBatchSize));
  }

  const batchResults = await mapConcurrent(
    batches,
    options.concurrency,
    async (batch) => {
      await gate.wait();
      return fetchTracksByIsrcBatch(clients.tidal.http, batch, options);
    },
    () => undefined
  );

  for (const track of batchResults.flat()) {
    const isrc = track.isrc?.toUpperCase();
    if (!isrc) {
      continue;
    }

    candidates.set(isrc, [...(candidates.get(isrc) ?? []), track]);
  }

  return candidates;
}

async function fetchSoundCloudAlternative(
  client: SoundCloudClient | undefined,
  row: ExportifyRow,
  options: Options
) {
  if (!client || !options.soundCloudFallback) {
    return undefined;
  }

  const firstArtist = firstArtistName(row.artistNames);
  const queries = [...new Set([
    buildQuery(row),
    [stripVersion(row.trackName), firstArtist].filter(Boolean).join(" "),
    [row.trackName, row.albumName].filter(Boolean).join(" ")
  ].filter((query) => query.trim().length > 0))];
  const candidates: Candidate[] = [];

  for (const query of queries) {
    const result = await client.searchResults(query, { limit: options.soundCloudLimit });
    addScoredTracks(row, candidates, result.tracks);
    const ranked = rankCandidates(candidates);
    if (isSoundCloudAlternative(row, ranked[0])) {
      return ranked[0];
    }
  }

  return rankCandidates(candidates).find((candidate) => isSoundCloudAlternative(row, candidate));
}

async function fetchAlbumCandidates(
  client: TidalClient,
  gate: RateGate,
  options: Options,
  row: ExportifyRow,
  albums: AlbumSummary[]
) {
  if (options.albumCandidates <= 0) {
    return [];
  }

  const rankedAlbums = albums
    .map((album) => scoreAlbum(row, album))
    .filter((candidate) => candidate.score >= 120)
    .sort((left, right) => right.score - left.score)
    .slice(0, options.albumCandidates);
  const candidates: Candidate[] = [];

  for (const candidate of rankedAlbums) {
    try {
      await gate.wait();
      const album = await client.getAlbum(candidate.album.ref.id);
      addScoredTracks(row, candidates, album.tracks ?? []);
      if (hasIsrcCandidate(candidates)) {
        break;
      }
    } catch {
    }
  }

  return candidates;
}

async function fetchArtistCandidates(
  client: TidalClient,
  gate: RateGate,
  options: Options,
  row: ExportifyRow,
  artists: ArtistSummary[]
) {
  if (options.artistCandidates <= 0 || (options.artistTrackPages <= 0 && options.artistAlbumPages <= 0)) {
    return [];
  }

  const uniqueArtists = new Map(artists.map((artist) => [artist.ref.id, artist]));
  const rankedArtists = [...uniqueArtists.values()]
    .map((artist) => ({ artist, score: scoreArtist(row, artist) }))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, options.artistCandidates);
  const candidates: Candidate[] = [];

  for (const candidate of rankedArtists) {
    let trackCursor: string | undefined;
    for (let page = 0; page < options.artistTrackPages; page += 1) {
      try {
        await gate.wait();
        const result = await client.getArtistTracks(candidate.artist.ref.id, {
          cursor: trackCursor,
          include: ["artists", "albums", "albums.coverArt"]
        });
        addScoredTracks(row, candidates, result.data);
        if (hasIsrcCandidate(candidates)) {
          return candidates;
        }
        trackCursor = result.page?.nextCursor;
        if (!trackCursor) {
          break;
        }
      } catch {
        break;
      }
    }

    let albumCursor: string | undefined;
    for (let page = 0; page < options.artistAlbumPages; page += 1) {
      try {
        await gate.wait();
        const result = await client.getArtistAlbums(candidate.artist.ref.id, {
          cursor: albumCursor,
          include: ["artists", "coverArt", "items"]
        });
        const rankedAlbums = result.data
          .map((album) => scoreAlbum(row, album))
          .filter((albumCandidate) => albumCandidate.score >= 120)
          .sort((left, right) => right.score - left.score)
          .slice(0, options.albumCandidates || 3);

        for (const albumCandidate of rankedAlbums) {
          await gate.wait();
          const album = await client.getAlbum(albumCandidate.album.ref.id);
          addScoredTracks(row, candidates, album.tracks ?? []);
          if (hasIsrcCandidate(candidates)) {
            return candidates;
          }
        }

        albumCursor = result.page?.nextCursor;
        if (!albumCursor) {
          break;
        }
      } catch {
        break;
      }
    }
  }

  return candidates;
}

function isPlausibleForHydration(candidate: Candidate) {
  return candidate.score >= 100
    || candidate.reasons.some((reason) => reason.startsWith("title-"))
    || candidate.reasons.some((reason) => reason.startsWith("duration-"));
}

async function hydrateCandidateTracks(
  client: TidalClient,
  gate: RateGate,
  options: Options,
  candidates: Candidate[]
) {
  const ids = candidates
    .filter(isPlausibleForHydration)
    .slice(0, options.hydrateCandidates)
    .map((candidate) => candidate.track.ref.id);
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) {
    return new Map<string, TrackSummary>();
  }

  await gate.wait();
  const result = await client.getTracks(uniqueIds, {
    include: ["artists", "albums", "albums.coverArt"]
  });

  return new Map(result.data.map((track) => [track.ref.id, track]));
}

async function hydrateRankedCandidates(
  client: TidalClient,
  gate: RateGate,
  options: Options,
  row: ExportifyRow,
  ranked: Candidate[]
) {
  if (options.isrcOnly || isConfident(ranked[0]) || options.hydrateCandidates <= 0) {
    return ranked;
  }

  const hydrated = await hydrateCandidateTracks(client, gate, options, ranked);
  if (hydrated.size === 0) {
    return ranked;
  }

  return rankCandidates(ranked.map((candidate) => {
    const track = hydrated.get(candidate.track.ref.id);
    return track ? scoreCandidate(row, track) : candidate;
  }));
}

async function hydrateAcceptedCandidate(
  client: TidalClient,
  gate: RateGate,
  options: Options,
  row: ExportifyRow,
  candidate: Candidate | undefined
) {
  if (!candidate || options.isrcOnly || !options.hydrateMatches || options.summaryOnly) {
    return candidate;
  }

  await gate.wait();
  const batch = await client.getTracks([candidate.track.ref.id], {
    include: ["artists", "albums", "albums.coverArt"]
  });
  const track = batch.data[0];
  return track ? scoreCandidate(row, track) : candidate;
}

async function analyzeRow(
  clients: CatalogClients,
  gate: RateGate,
  options: Options,
  row: ExportifyRow,
  isrcCandidates: TrackSummary[] = []
): Promise<MatchResult> {
  const firstArtist = firstArtistName(row.artistNames);
  const queries = buildTrackQueries(row, options);
  const sources: CandidateSources = {
    candidates: isrcCandidates.map((track) => scoreCandidate(row, track)),
    albums: [],
    artists: []
  };
  let firstQuery = queries[0] ?? row.trackName;

  try {
    if (!options.isrcOnly && !hasIsrcCandidate(sources.candidates)) {
      for (const query of queries) {
        firstQuery = firstQuery || query;
        await gate.wait();
        const result = await searchTracksRaw(clients.tidal.http, query, options);
        addSearchResult(row, sources, result);

        if (hasIsrcCandidate(sources.candidates)) {
          break;
        }
      }
    }

    if (!options.isrcOnly && options.albumCandidates > 0 && !hasIsrcCandidate(sources.candidates)) {
      const albumQuery = buildAlbumQuery(row);
      if (albumQuery) {
        await gate.wait();
        const result = await searchTracksRaw(clients.tidal.http, albumQuery, options);
        addSearchResult(row, sources, result);
      }

      sources.candidates.push(...await fetchAlbumCandidates(clients.tidal.catalog, gate, options, row, sources.albums));
    }

    if (!options.isrcOnly && !hasIsrcCandidate(sources.candidates) && options.artistCandidates > 0) {
      if (firstArtist) {
        await gate.wait();
        const result = await searchTracksRaw(clients.tidal.http, firstArtist, options);
        addSearchResult(row, sources, result, { tracks: 0, albums: 0, artists: 10 });
      }

      sources.candidates.push(...await fetchArtistCandidates(clients.tidal.catalog, gate, options, row, sources.artists));
    }

    const ranked = await hydrateRankedCandidates(
      clients.tidal.catalog,
      gate,
      options,
      row,
      rankCandidates(sources.candidates)
    );
    const matched = await hydrateAcceptedCandidate(
      clients.tidal.catalog,
      gate,
      options,
      row,
      isConfident(ranked[0]) ? ranked[0] : undefined
    );
    const soundCloudAlternative = matched || options.isrcOnly
      ? undefined
      : await fetchSoundCloudAlternative(clients.soundcloud, row, options);
    return {
      row,
      query: firstQuery,
      matched,
      soundCloudAlternative,
      alternatives: ranked
        .filter((candidate) => candidate.track.ref.id !== matched?.track.ref.id)
        .slice(0, options.alternatives)
    };
  } catch (error) {
    return {
      row,
      query: firstQuery,
      alternatives: [],
      error: error instanceof Error ? error.message : String(error)
    };
  }
}

async function mapConcurrent<TInput, TOutput>(
  inputs: TInput[],
  concurrency: number,
  worker: (input: TInput) => Promise<TOutput>,
  onDone: (output: TOutput, done: number) => void
) {
  const outputs = new Array<TOutput>(inputs.length);
  let nextIndex = 0;
  let done = 0;

  async function runWorker() {
    while (nextIndex < inputs.length) {
      const index = nextIndex;
      nextIndex += 1;
      const output = await worker(inputs[index]!);
      outputs[index] = output;
      done += 1;
      onDone(output, done);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, inputs.length) }, runWorker));
  return outputs;
}

function percentile(values: number[], percentileValue: number) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const index = Math.min(sorted.length - 1, Math.floor((percentileValue / 100) * sorted.length));
  return sorted[index] ?? 0;
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  if (!options.debugHttp) {
    console.debug = () => undefined;
  }

  const content = readFileSync(options.csvPath, "utf8");
  const allRows = parseExportifyRows(content);
  const selectedRows = options.rowIndices
    ? allRows.filter((row) => options.rowIndices!.has(row.index))
    : allRows;
  const rows = options.limit ? selectedRows.slice(0, options.limit) : selectedRows;
  const clients = createCatalogClients(options);
  const gate = new RateGate(options.rps);
  const startedAt = performance.now();
  const latencies: number[] = [];
  const isrcPrefetchStartedAt = performance.now();
  const isrcCandidates = await fetchIsrcCandidates(clients, gate, options, rows);
  const isrcPrefetchSeconds = (performance.now() - isrcPrefetchStartedAt) / 1000;
  const isrcPrefetchHits = rows.filter((row) => row.isrc && isrcCandidates.has(row.isrc)).length;

  console.log(`Analyzing ${rows.length}/${allRows.length} Exportify rows with rps=${options.rps}, concurrency=${options.concurrency}, rawSearch=${!options.isrcOnly}, isrcOnly=${options.isrcOnly}, isrcBatchSize=${options.isrcBatchSize}, isrcPrefetchHits=${isrcPrefetchHits}, isrcPrefetch=${isrcPrefetchSeconds.toFixed(2)}s, isrcQuery=${options.isrcQuery}, hydrateCandidates=${options.hydrateCandidates}, albumCandidates=${options.albumCandidates}, artistCandidates=${options.artistCandidates}, artistTrackPages=${options.artistTrackPages}, artistAlbumPages=${options.artistAlbumPages}, soundCloudFallback=${options.soundCloudFallback}, hydrateMatches=${options.hydrateMatches}.`);

  const results = await mapConcurrent(
    rows,
    options.concurrency,
    async (row) => {
      const rowStartedAt = performance.now();
      const result = await analyzeRow(clients, gate, options, row, row.isrc ? isrcCandidates.get(row.isrc) : undefined);
      latencies.push(performance.now() - rowStartedAt);
      return result;
    },
    (_result, done) => {
      if (done % options.progressEvery === 0 || done === rows.length) {
        const elapsedSeconds = (performance.now() - startedAt) / 1000;
        console.log(`progress ${done}/${rows.length} (${(done / elapsedSeconds).toFixed(1)} rows/s)`);
      }
    }
  );

  const elapsedSeconds = (performance.now() - startedAt) / 1000;
  const matched = results.filter((result) => result.matched);
  const soundCloudAlternatives = results.filter((result) => !result.matched && result.soundCloudAlternative);
  const failed = results.filter((result) => result.error);
  const review = results.filter((result) => !result.matched && !result.soundCloudAlternative && !result.error && needsReview(result.alternatives[0]));
  const notFound = results.filter((result) => !result.matched && !result.soundCloudAlternative && !result.error && !needsReview(result.alternatives[0]));
  const withIsrc = rows.filter((row) => row.isrc).length;
  const isrcMatches = matched.filter((result) => result.matched?.reasons.includes("isrc")).length;

  writeMappedOutput(results, options);

  console.log("");
  console.log("Summary");
  console.log(`Rows: ${rows.length}`);
  console.log(`Matched: ${matched.length} (${((matched.length / rows.length) * 100).toFixed(1)}%)`);
  console.log(`ISRC available: ${withIsrc}`);
  console.log(`ISRC matches: ${isrcMatches}`);
  console.log(`SoundCloud alternatives: ${soundCloudAlternatives.length}`);
  console.log(`Needs review: ${review.length}`);
  console.log(`Not found/confident: ${notFound.length}`);
  console.log(`Errors: ${failed.length}`);
  console.log(`Elapsed: ${elapsedSeconds.toFixed(2)}s`);
  console.log(`Throughput: ${(rows.length / elapsedSeconds).toFixed(1)} rows/s`);
  console.log(`Latency p50/p95: ${percentile(latencies, 50).toFixed(0)}ms / ${percentile(latencies, 95).toFixed(0)}ms`);
  if (options.mappedOutput) {
    console.log(`Mapped output: ${options.mappedOutput} (${options.mappedFormat})`);
  }

  if (options.summaryOnly) {
    return;
  }

  console.log("");
  console.log("Matched tracks");
  for (const result of matched) {
    console.log(`#${result.row.index} ${result.row.trackName} - ${result.row.artistNames}`);
    console.log(`  => score=${result.matched!.score} [${result.matched!.reasons.join(", ")}] ${formatTrack(result.matched!.track)}`);
  }

  if (review.length > 0) {
    console.log("");
    console.log("Needs review");
    for (const result of review) {
      console.log(`#${result.row.index} ${result.row.trackName} - ${result.row.artistNames} | album=${result.row.albumName} | ISRC=${result.row.isrc || "none"}`);
      for (const alternative of result.alternatives) {
        console.log(`  alt score=${alternative.score} [${alternative.reasons.join(", ")}] ${formatTrack(alternative.track)}`);
      }
    }
  }

  if (soundCloudAlternatives.length > 0) {
    console.log("");
    console.log("SoundCloud alternatives");
    for (const result of soundCloudAlternatives) {
      console.log(`#${result.row.index} ${result.row.trackName} - ${result.row.artistNames} | album=${result.row.albumName} | ISRC=${result.row.isrc || "none"}`);
      console.log(`  => score=${result.soundCloudAlternative!.score} [${result.soundCloudAlternative!.reasons.join(", ")}] ${formatTrack(result.soundCloudAlternative!.track)}`);
    }
  }

  if (notFound.length > 0) {
    console.log("");
    console.log("Not found / low confidence");
    for (const result of notFound) {
      console.log(`#${result.row.index} ${result.row.trackName} - ${result.row.artistNames} | album=${result.row.albumName} | ISRC=${result.row.isrc || "none"}`);
      if (result.alternatives.length === 0) {
        console.log("  alternatives: none");
        continue;
      }
      for (const alternative of result.alternatives) {
        console.log(`  alt score=${alternative.score} [${alternative.reasons.join(", ")}] ${formatTrack(alternative.track)}`);
      }
    }
  }

  if (failed.length > 0) {
    console.log("");
    console.log("Errors");
    for (const result of failed) {
      console.log(`#${result.row.index} ${result.row.trackName} - ${result.row.artistNames}: ${result.error}`);
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
