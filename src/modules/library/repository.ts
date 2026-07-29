import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { db } from "../../db/db";
import { liked_track_artists, liked_tracks } from "../../db/schema";
import { artistsToSnapshotRows, trackFromSnapshotRow, trackToSnapshotColumns } from "../media-snapshots";
import { CatalogSnapshotRepository } from "../catalog-snapshots/repository";
import type { ProviderName } from "../../providers";
import type { TrackSummary } from "../../types/media";
import type { LikedTrackItem, LikedTracksPage, TrackLikeRef } from "./types";

type Database = typeof db;
type LikedTrackRow = typeof liked_tracks.$inferSelect;
type LikedTrackArtistRow = typeof liked_track_artists.$inferSelect;

function toIso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toLikedTrackItem(row: LikedTrackRow, artists: LikedTrackArtistRow[]): LikedTrackItem {
  return {
    provider: row.provider as ProviderName,
    trackId: row.provider_track_id,
    track: trackFromSnapshotRow(row, artists),
    likedAt: toIso(row.created_at)
  };
}

function parseCursor(cursor?: string) {
  if (!cursor || !/^\d+$/.test(cursor)) {
    return null;
  }

  const id = Number.parseInt(cursor, 10);
  return Number.isFinite(id) && id > 0 ? id : null;
}

export class LibraryRepository {
  private readonly catalogSnapshots = new CatalogSnapshotRepository();

  constructor(private readonly database: Database) {}

  async getLikedTrack(userId: number, provider: ProviderName, trackId: string): Promise<LikedTrackItem | null> {
    const [row] = await this.database
      .select()
      .from(liked_tracks)
      .where(and(
        eq(liked_tracks.user_id, userId),
        eq(liked_tracks.provider, provider),
        eq(liked_tracks.provider_track_id, trackId)
      ))
      .limit(1);

    if (!row) {
      return null;
    }

    const artists = await this.artistsByLikedTrackId([row]);
    return toLikedTrackItem(row, artists.get(row.id) ?? []);
  }

  async listLikedTracks(userId: number, limit: number, cursor?: string): Promise<LikedTracksPage> {
    const cursorId = parseCursor(cursor);
    const filters = cursorId
      ? and(eq(liked_tracks.user_id, userId), lt(liked_tracks.id, cursorId))
      : eq(liked_tracks.user_id, userId);

    const rows = await this.database
      .select()
      .from(liked_tracks)
      .where(filters)
      .orderBy(desc(liked_tracks.created_at), desc(liked_tracks.id))
      .limit(limit + 1);

    const pageRows = rows.slice(0, limit);
    const artists = await this.artistsByLikedTrackId(pageRows);
    const hasNextPage = rows.length > limit;
    const cursorRow = pageRows[pageRows.length - 1];

    return {
      data: pageRows.map((row) => toLikedTrackItem(row, artists.get(row.id) ?? [])),
      page: hasNextPage && cursorRow ? { nextCursor: String(cursorRow.id) } : undefined
    };
  }

  async countLikedTracks(userId: number): Promise<number> {
    const [row] = await this.database
      .select({
        count: sql<number>`count(*)::int`
      })
      .from(liked_tracks)
      .where(eq(liked_tracks.user_id, userId));

    return row?.count ?? 0;
  }

  async likeTrack(userId: number, track: TrackSummary): Promise<LikedTrackItem> {
    return this.database.transaction(async (tx) => {
      const canonicalTrackId = await this.catalogSnapshots.upsertTrack(tx, track);
      const [inserted] = await tx.insert(liked_tracks)
        .values({
          user_id: userId,
          track_id: canonicalTrackId,
          ...trackToSnapshotColumns(track)
        })
        .onConflictDoNothing({
          target: [
            liked_tracks.user_id,
            liked_tracks.provider,
            liked_tracks.provider_track_id
          ]
        })
        .returning();

      const row = inserted ?? await this.findRow(tx, userId, track.ref.provider, track.ref.id);
      if (!row) {
        throw new Error("Liked track could not be stored");
      }

      if (inserted) {
        const artistRows = artistsToSnapshotRows(track.artists).map((artist) => ({
          liked_track_id: inserted.id,
          ...artist
        }));
        if (artistRows.length > 0) {
          await tx.insert(liked_track_artists).values(artistRows);
        }
      }

      if (!inserted && row.track_id === null) {
        await tx.update(liked_tracks)
          .set({ track_id: canonicalTrackId })
          .where(eq(liked_tracks.id, row.id));
      }

      const artists = await this.artistsByLikedTrackId([row], tx);
      return toLikedTrackItem(row, artists.get(row.id) ?? []);
    });
  }

  async unlikeTrack(userId: number, provider: ProviderName, trackId: string) {
    await this.database.delete(liked_tracks)
      .where(and(
        eq(liked_tracks.user_id, userId),
        eq(liked_tracks.provider, provider),
        eq(liked_tracks.provider_track_id, trackId)
      ));
  }

  async contains(userId: number, provider: ProviderName, trackId: string) {
    const [row] = await this.database
      .select({ id: liked_tracks.id })
      .from(liked_tracks)
      .where(and(
        eq(liked_tracks.user_id, userId),
        eq(liked_tracks.provider, provider),
        eq(liked_tracks.provider_track_id, trackId)
      ))
      .limit(1);

    return Boolean(row);
  }

  async containsMany(userId: number, tracks: TrackLikeRef[]) {
    if (tracks.length === 0) {
      return new Set<string>();
    }

    const rows = await this.database
      .select({
        provider: liked_tracks.provider,
        trackId: liked_tracks.provider_track_id
      })
      .from(liked_tracks)
      .where(and(
        eq(liked_tracks.user_id, userId),
        inArray(liked_tracks.provider_track_id, tracks.map((track) => track.id))
      ));

    return new Set(rows.map((row) => `${row.provider}:${row.trackId}`));
  }

  private async findRow(
    database: Pick<Database, "select">,
    userId: number,
    provider: ProviderName,
    trackId: string
  ) {
    const [row] = await database
      .select()
      .from(liked_tracks)
      .where(and(
        eq(liked_tracks.user_id, userId),
        eq(liked_tracks.provider, provider),
        eq(liked_tracks.provider_track_id, trackId)
      ))
      .limit(1);

    return row ?? null;
  }

  private async artistsByLikedTrackId(
    rows: LikedTrackRow[],
    database: Pick<Database, "select"> = this.database
  ) {
    const artists = rows.length > 0
      ? await database
          .select()
          .from(liked_track_artists)
          .where(inArray(liked_track_artists.liked_track_id, rows.map((row) => row.id)))
          .orderBy(asc(liked_track_artists.liked_track_id), asc(liked_track_artists.position))
      : [];

    const artistsByTrackId = new Map<number, LikedTrackArtistRow[]>();
    for (const artist of artists) {
      const current = artistsByTrackId.get(artist.liked_track_id) ?? [];
      current.push(artist);
      artistsByTrackId.set(artist.liked_track_id, current);
    }

    return artistsByTrackId;
  }
}
