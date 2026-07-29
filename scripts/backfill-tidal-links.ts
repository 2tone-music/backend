import { and, eq, isNotNull, sql } from "drizzle-orm";
import { db, postgresClient } from "../src/db/db";
import {
  liked_track_artists,
  liked_tracks,
  playback_history,
  playback_history_artists,
  playlist_track_artists,
  playlist_tracks
} from "../src/db/schema";

type BackfillOptions = {
  dryRun: boolean;
};

function parseOptions(): BackfillOptions {
  return { dryRun: process.argv.includes("--dry-run") };
}

function tidalUrlExpr(kind: string, idColumn: unknown) {
  return sql`(${`https://tidal.com/${kind}/`} || ${idColumn})`;
}

async function backfillArtistTable(
  table: typeof playlist_track_artists | typeof liked_track_artists | typeof playback_history_artists,
  dryRun: boolean,
) {
  const url = tidalUrlExpr("artist", table.provider_artist_id);
  const where = and(eq(table.provider, "tidal"), sql`${table.provider_url} IS DISTINCT FROM ${url}`);

  const [{ count }] = await db.select({ count: sql<number>`count(*)::int` }).from(table).where(where);

  if (count > 0 && !dryRun) {
    await db.update(table).set({ provider_url: url }).where(where);
  }

  return count;
}

async function backfillTrackTable(
  table: typeof playlist_tracks | typeof liked_tracks | typeof playback_history,
  dryRun: boolean,
) {
  const trackUrl = tidalUrlExpr("track", table.provider_track_id);
  const trackWhere = and(eq(table.provider, "tidal"), sql`${table.provider_url} IS DISTINCT FROM ${trackUrl}`);

  const albumUrl = tidalUrlExpr("album", table.album_id);
  const albumWhere = and(
    eq(table.album_provider, "tidal"),
    isNotNull(table.album_id),
    sql`${table.album_url} IS DISTINCT FROM ${albumUrl}`,
  );

  const [[{ count: trackCount }], [{ count: albumCount }]] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(table).where(trackWhere),
    db.select({ count: sql<number>`count(*)::int` }).from(table).where(albumWhere),
  ]);

  if (!dryRun) {
    if (trackCount > 0) {
      await db.update(table).set({ provider_url: trackUrl }).where(trackWhere);
    }
    if (albumCount > 0) {
      await db.update(table).set({ album_url: albumUrl }).where(albumWhere);
    }
  }

  return { trackCount, albumCount };
}

async function main() {
  const { dryRun } = parseOptions();
  if (dryRun) {
    console.log("Dry run enabled; no rows will be updated.");
  }

  const artistTables = [
    { name: "playlist_track_artists", table: playlist_track_artists },
    { name: "liked_track_artists", table: liked_track_artists },
    { name: "playback_history_artists", table: playback_history_artists },
  ] as const;

  for (const { name, table } of artistTables) {
    const count = await backfillArtistTable(table, dryRun);
    console.log(`${name}: ${dryRun ? "would fix" : "fixed"} ${count} artist url(s).`);
  }

  const trackTables = [
    { name: "playlist_tracks", table: playlist_tracks },
    { name: "liked_tracks", table: liked_tracks },
    { name: "playback_history", table: playback_history },
  ] as const;

  for (const { name, table } of trackTables) {
    const { trackCount, albumCount } = await backfillTrackTable(table, dryRun);
    console.log(`${name}: ${dryRun ? "would fix" : "fixed"} ${trackCount} track url(s), ${albumCount} album url(s).`);
  }

  console.log("Done.");
}

main()
  .catch((error) => {
    console.error(`Backfill failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await postgresClient.end();
  });
