import { asc, inArray, isNull, sql } from "drizzle-orm";
import { db, postgresClient } from "../src/db/db";
import {
  liked_track_artists,
  liked_tracks,
  media_tracks,
  playback_history,
  playback_history_artists,
  playlist_track_artists,
  playlist_tracks
} from "../src/db/schema";
import { CatalogSnapshotRepository } from "../src/modules/catalog-snapshots/repository";
import { trackFromSnapshotRow } from "../src/modules/media-snapshots";

type Candidate = {
  track: Parameters<typeof trackFromSnapshotRow>[0];
  artists: Parameters<typeof trackFromSnapshotRow>[1];
  score: number;
};

function key(provider: string, trackId: string) {
  return `${provider}:${trackId}`;
}

function score(row: object, artistCount: number) {
  const snapshot = row as Record<string, unknown>;
  const mediaFields = [
    "provider_url", "track_title", "track_duration_ms", "track_explicit",
    "track_image_url", "track_image_artwork_id", "track_image_width", "track_image_height",
    "track_popularity", "track_stat_plays", "track_stat_likes", "track_stat_reposts", "track_stat_comments",
    "track_version", "track_description", "track_release_date", "track_genre", "track_isrc",
    "track_copyright", "track_bpm", "track_key", "track_key_scale", "track_access_type",
    "track_availability", "track_media_tags", "track_external_links", "track_created_at",
    "album_provider", "album_id", "album_url", "album_title", "album_image_url",
    "album_image_artwork_id", "album_image_width", "album_image_height", "album_type",
    "album_release_date", "album_duration_ms", "album_number_of_items", "album_copyright"
  ];
  return artistCount * 10 + mediaFields.filter((field) => snapshot[field] !== null && snapshot[field] !== undefined).length;
}

function groupByParent<Row>(rows: Row[], parentId: (row: Row) => number) {
  const grouped = new Map<number, Row[]>();
  for (const row of rows) {
    const id = parentId(row);
    const current = grouped.get(id) ?? [];
    current.push(row);
    grouped.set(id, current);
  }
  return grouped;
}

async function collectCandidates() {
  const candidates = new Map<string, Candidate>();

  const add = (row: Candidate["track"], artists: Candidate["artists"]) => {
    const candidate: Candidate = { track: row, artists, score: score(row, artists.length) };
    const candidateKey = key(row.provider, row.provider_track_id);
    const current = candidates.get(candidateKey);
    if (!current || candidate.score > current.score) candidates.set(candidateKey, candidate);
  };

  const likedRows = await db.select().from(liked_tracks);
  const likedArtists = likedRows.length > 0
    ? await db.select().from(liked_track_artists).where(inArray(liked_track_artists.liked_track_id, likedRows.map((row) => row.id))).orderBy(asc(liked_track_artists.liked_track_id), asc(liked_track_artists.position))
    : [];
  const likedArtistsByRow = groupByParent(likedArtists, (artist) => artist.liked_track_id);
  for (const row of likedRows) add(row, likedArtistsByRow.get(row.id) ?? []);

  const playlistRows = await db.select().from(playlist_tracks);
  const playlistArtists = playlistRows.length > 0
    ? await db.select().from(playlist_track_artists).where(inArray(playlist_track_artists.playlist_track_id, playlistRows.map((row) => row.id))).orderBy(asc(playlist_track_artists.playlist_track_id), asc(playlist_track_artists.position))
    : [];
  const playlistArtistsByRow = groupByParent(playlistArtists, (artist) => artist.playlist_track_id);
  for (const row of playlistRows) add(row, playlistArtistsByRow.get(row.id) ?? []);

  const historyRows = await db.select().from(playback_history);
  const historyArtists = historyRows.length > 0
    ? await db.select().from(playback_history_artists).where(inArray(playback_history_artists.playback_history_id, historyRows.map((row) => row.id))).orderBy(asc(playback_history_artists.playback_history_id), asc(playback_history_artists.position))
    : [];
  const historyArtistsByRow = groupByParent(historyArtists, (artist) => artist.playback_history_id);
  for (const row of historyRows) add(row, historyArtistsByRow.get(row.id) ?? []);

  return candidates;
}

async function main() {
  const candidates = await collectCandidates();
  const snapshots = new CatalogSnapshotRepository();

  console.log(`Backfilling ${candidates.size} distinct canonical tracks…`);
  await db.transaction(async (tx) => {
    for (const candidate of candidates.values()) {
      await snapshots.upsertTrack(tx, trackFromSnapshotRow(candidate.track, candidate.artists));
    }

    await tx.execute(sql`
      update liked_tracks legacy
      set track_id = canonical.id
      from media_tracks canonical
      where legacy.track_id is null
        and canonical.provider = legacy.provider
        and canonical.provider_track_id = legacy.provider_track_id
    `);
    await tx.execute(sql`
      update playlist_tracks legacy
      set track_id = canonical.id
      from media_tracks canonical
      where legacy.track_id is null
        and canonical.provider = legacy.provider
        and canonical.provider_track_id = legacy.provider_track_id
    `);
    await tx.execute(sql`
      update playback_history legacy
      set track_id = canonical.id
      from media_tracks canonical
      where legacy.track_id is null
        and canonical.provider = legacy.provider
        and canonical.provider_track_id = legacy.provider_track_id
    `);
  });

  const [likes, playlistItems, history] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(liked_tracks).where(isNull(liked_tracks.track_id)),
    db.select({ count: sql<number>`count(*)::int` }).from(playlist_tracks).where(isNull(playlist_tracks.track_id)),
    db.select({ count: sql<number>`count(*)::int` }).from(playback_history).where(isNull(playback_history.track_id))
  ]);
  const missing = (likes[0]?.count ?? 0) + (playlistItems[0]?.count ?? 0) + (history[0]?.count ?? 0);
  if (missing > 0) {
    throw new Error(`Backfill finished with ${missing} legacy rows missing track_id`);
  }

  const [canonical] = await db.select({ count: sql<number>`count(*)::int` }).from(media_tracks);
  console.log(`Done: ${canonical?.count ?? 0} canonical tracks; all durable references populated.`);
}

try {
  await main();
} finally {
  await postgresClient.end();
}
