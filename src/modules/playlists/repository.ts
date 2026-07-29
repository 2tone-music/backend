import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { db } from "../../db/db";
import { playlist_track_artists, playlist_tracks, playlists } from "../../db/schema";
import { artistsToSnapshotRows, trackFromSnapshotRow, trackToSnapshotColumns } from "../media-snapshots";
import { CatalogSnapshotRepository } from "../catalog-snapshots/repository";
import type { ProviderName } from "../../providers";
import type { TrackSummary } from "../../types/media";
import type {
  AddPlaylistTrackInput,
  CreatePlaylistInput,
  Playlist,
  PlaylistCoverInput,
  PlaylistDetail,
  PlaylistItem,
  ReorderPlaylistTrackInput,
  UpdatePlaylistInput
} from "./types";

type Database = typeof db;
type PlaylistRow = typeof playlists.$inferSelect;
type PlaylistTrackRow = typeof playlist_tracks.$inferSelect;
type PlaylistTrackArtistRow = typeof playlist_track_artists.$inferSelect;

function toIso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toPlaylist(row: PlaylistRow, trackCount = 0): Playlist {
  return {
    id: String(row.id),
    ownerUserId: row.owner_user_id,
    name: row.name,
    description: row.description,
    cover: row.cover_key && row.cover_url && row.cover_version
      ? {
          key: row.cover_key,
          url: row.cover_url,
          width: row.cover_width,
          height: row.cover_height,
          version: row.cover_version
        }
      : null,
    isPublic: row.is_public,
    trackCount,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at)
  };
}

function toPlaylistItem(row: PlaylistTrackRow, artists: PlaylistTrackArtistRow[]): PlaylistItem {
  return {
    id: String(row.id),
    playlistId: String(row.playlist_id),
    position: row.position,
    addedAt: toIso(row.added_at),
    addedByUserId: row.added_by_user_id,
    provider: row.provider as ProviderName,
    providerTrackId: row.provider_track_id,
    providerUrl: row.provider_url ?? undefined,
    track: trackFromSnapshotRow(row, artists)
  };
}

function normalizeName(value: string) {
  const name = value.trim();
  if (name.length < 1 || name.length > 160) {
    throw new Error("Playlist name must be 1-160 characters");
  }

  return name;
}

function normalizeDescription(value: string | null | undefined) {
  if (value === null) {
    return null;
  }

  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, 2000) : null;
}

export class PlaylistsRepository {
  private readonly catalogSnapshots = new CatalogSnapshotRepository();

  constructor(private readonly database: Database) {}

  async create(ownerUserId: number, input: CreatePlaylistInput): Promise<PlaylistDetail> {
    const [row] = await this.database.insert(playlists)
      .values({
        owner_user_id: ownerUserId,
        name: normalizeName(input.name),
        description: normalizeDescription(input.description),
        is_public: input.isPublic ?? false,
        updated_at: new Date()
      })
      .returning();

    return {
      ...toPlaylist(row!, 0),
      tracks: []
    };
  }

  async listOwned(ownerUserId: number): Promise<Playlist[]> {
    const rows = await this.database
      .select({
        playlist: playlists,
        trackCount: sql<number>`count(${playlist_tracks.id})::int`
      })
      .from(playlists)
      .leftJoin(playlist_tracks, eq(playlist_tracks.playlist_id, playlists.id))
      .where(eq(playlists.owner_user_id, ownerUserId))
      .groupBy(playlists.id)
      .orderBy(desc(playlists.updated_at));

    return rows.map((row) => toPlaylist(row.playlist, row.trackCount));
  }

  async searchPublic(query?: string): Promise<Playlist[]> {
    const trimmed = query?.trim();
    const filters = trimmed
      ? and(
          eq(playlists.is_public, true),
          or(
            ilike(playlists.name, `%${trimmed}%`),
            ilike(playlists.description, `%${trimmed}%`)
          )
        )
      : eq(playlists.is_public, true);

    const rows = await this.database
      .select({
        playlist: playlists,
        trackCount: sql<number>`count(${playlist_tracks.id})::int`
      })
      .from(playlists)
      .leftJoin(playlist_tracks, eq(playlist_tracks.playlist_id, playlists.id))
      .where(filters)
      .groupBy(playlists.id)
      .orderBy(desc(playlists.updated_at))
      .limit(50);

    return rows.map((row) => toPlaylist(row.playlist, row.trackCount));
  }

  async getAccessible(playlistId: number, requesterUserId: number): Promise<PlaylistDetail | null> {
    const [row] = await this.database
      .select()
      .from(playlists)
      .where(
        and(
          eq(playlists.id, playlistId),
          or(eq(playlists.owner_user_id, requesterUserId), eq(playlists.is_public, true))
        )
      )
      .limit(1);

    if (!row) {
      return null;
    }

    return this.detailFromRow(row);
  }

  async getOwned(playlistId: number, ownerUserId: number): Promise<PlaylistDetail | null> {
    const [row] = await this.database
      .select()
      .from(playlists)
      .where(and(eq(playlists.id, playlistId), eq(playlists.owner_user_id, ownerUserId)))
      .limit(1);

    if (!row) {
      return null;
    }

    return this.detailFromRow(row);
  }

  async update(playlistId: number, ownerUserId: number, input: UpdatePlaylistInput): Promise<PlaylistDetail | null> {
    const values: Partial<typeof playlists.$inferInsert> = {
      updated_at: new Date()
    };

    if (input.name !== undefined) {
      values.name = normalizeName(input.name);
    }

    if (input.description !== undefined) {
      values.description = normalizeDescription(input.description);
    }

    if (input.isPublic !== undefined) {
      values.is_public = input.isPublic;
    }

    const [row] = await this.database.update(playlists)
      .set(values)
      .where(and(eq(playlists.id, playlistId), eq(playlists.owner_user_id, ownerUserId)))
      .returning();

    if (!row) {
      return null;
    }

    return this.detailFromRow(row);
  }

  async setCover(playlistId: number, ownerUserId: number, cover: PlaylistCoverInput): Promise<PlaylistDetail | null> {
    const [row] = await this.database.update(playlists)
      .set({
        cover_key: cover.key,
        cover_url: cover.url,
        cover_width: cover.width,
        cover_height: cover.height,
        cover_version: cover.version,
        updated_at: new Date()
      })
      .where(and(eq(playlists.id, playlistId), eq(playlists.owner_user_id, ownerUserId)))
      .returning();

    if (!row) {
      return null;
    }

    return this.detailFromRow(row);
  }

  async clearCover(playlistId: number, ownerUserId: number): Promise<PlaylistDetail | null> {
    const [row] = await this.database.update(playlists)
      .set({
        cover_key: null,
        cover_url: null,
        cover_width: null,
        cover_height: null,
        cover_version: null,
        updated_at: new Date()
      })
      .where(and(eq(playlists.id, playlistId), eq(playlists.owner_user_id, ownerUserId)))
      .returning();

    if (!row) {
      return null;
    }

    return this.detailFromRow(row);
  }

  async delete(playlistId: number, ownerUserId: number): Promise<boolean> {
    const deleted = await this.database.delete(playlists)
      .where(and(eq(playlists.id, playlistId), eq(playlists.owner_user_id, ownerUserId)))
      .returning({ id: playlists.id });

    return deleted.length > 0;
  }

  async addTrack(playlistId: number, ownerUserId: number, addedByUserId: number, input: AddPlaylistTrackInput): Promise<PlaylistDetail | null> {
    return this.database.transaction(async (tx) => {
      const [playlist] = await tx.select()
        .from(playlists)
        .where(and(eq(playlists.id, playlistId), eq(playlists.owner_user_id, ownerUserId)))
        .limit(1);

      if (!playlist) {
        return null;
      }

      const [{ nextPosition }] = await tx
        .select({
          nextPosition: sql<number>`coalesce(max(${playlist_tracks.position}), 0)::int + 1`
        })
        .from(playlist_tracks)
        .where(eq(playlist_tracks.playlist_id, playlistId));
      const position = input.position && input.position > 0
        ? Math.min(input.position, nextPosition)
        : nextPosition;

      await tx.update(playlist_tracks)
        .set({ position: sql`-${playlist_tracks.position}` })
        .where(and(eq(playlist_tracks.playlist_id, playlistId), sql`${playlist_tracks.position} >= ${position}`));

      await tx.update(playlist_tracks)
        .set({ position: sql`(-${playlist_tracks.position}) + 1` })
        .where(and(eq(playlist_tracks.playlist_id, playlistId), sql`${playlist_tracks.position} < 0`));

      const [trackRow] = await tx.insert(playlist_tracks)
        .values({
          playlist_id: playlistId,
          position,
          track_id: await this.catalogSnapshots.upsertTrack(tx, input.track),
          ...trackToSnapshotColumns(input.track),
          added_by_user_id: addedByUserId
        })
        .returning();

      const artistRows = artistsToSnapshotRows(input.track.artists).map((artist) => ({
        playlist_track_id: trackRow!.id,
        ...artist
      }));
      if (artistRows.length > 0) {
        await tx.insert(playlist_track_artists).values(artistRows);
      }

      const [updatedPlaylist] = await tx.update(playlists)
        .set({ updated_at: new Date() })
        .where(eq(playlists.id, playlistId))
        .returning();

      return this.detailFromRow(updatedPlaylist!, tx);
    });
  }

  async bulkAppendTracks(playlistId: number, ownerUserId: number, addedByUserId: number, tracks: TrackSummary[]): Promise<PlaylistDetail | null> {
    return this.database.transaction(async (tx) => {
      const [playlist] = await tx.select()
        .from(playlists)
        .where(and(eq(playlists.id, playlistId), eq(playlists.owner_user_id, ownerUserId)))
        .limit(1);

      if (!playlist) {
        return null;
      }

      if (tracks.length === 0) {
        return this.detailFromRow(playlist, tx);
      }

      const [{ nextPosition }] = await tx
        .select({
          nextPosition: sql<number>`coalesce(max(${playlist_tracks.position}), 0)::int + 1`
        })
        .from(playlist_tracks)
        .where(eq(playlist_tracks.playlist_id, playlistId));

      const canonicalTrackIds: number[] = [];
      for (const track of tracks) {
        canonicalTrackIds.push(await this.catalogSnapshots.upsertTrack(tx, track));
      }
      const trackRows = await tx.insert(playlist_tracks)
        .values(tracks.map((track, index) => ({
          playlist_id: playlistId,
          position: nextPosition! + index,
          track_id: canonicalTrackIds[index],
          ...trackToSnapshotColumns(track),
          added_by_user_id: addedByUserId
        })))
        .returning();
      const rowByPosition = new Map(trackRows.map((row) => [row.position, row]));

      const artistRows = tracks.flatMap((track, index) => {
        const trackRow = rowByPosition.get(nextPosition! + index);
        if (!trackRow) {
          return [];
        }

        return artistsToSnapshotRows(track.artists).map((artist) => ({
          playlist_track_id: trackRow.id,
          ...artist
        }));
      });
      if (artistRows.length > 0) {
        await tx.insert(playlist_track_artists).values(artistRows);
      }

      const [updatedPlaylist] = await tx.update(playlists)
        .set({ updated_at: new Date() })
        .where(eq(playlists.id, playlistId))
        .returning();

      return this.detailFromRow(updatedPlaylist!, tx);
    });
  }

  async removeTrack(playlistId: number, ownerUserId: number, itemId: number): Promise<PlaylistDetail | null> {
    return this.database.transaction(async (tx) => {
      const [playlist] = await tx.select()
        .from(playlists)
        .where(and(eq(playlists.id, playlistId), eq(playlists.owner_user_id, ownerUserId)))
        .limit(1);

      if (!playlist) {
        return null;
      }

      const [deleted] = await tx.delete(playlist_tracks)
        .where(and(eq(playlist_tracks.id, itemId), eq(playlist_tracks.playlist_id, playlistId)))
        .returning({ position: playlist_tracks.position });

      if (!deleted) {
        return this.detailFromRow(playlist, tx);
      }

      await tx.update(playlist_tracks)
        .set({ position: sql`-${playlist_tracks.position}` })
        .where(and(eq(playlist_tracks.playlist_id, playlistId), sql`${playlist_tracks.position} > ${deleted.position}`));

      await tx.update(playlist_tracks)
        .set({ position: sql`(-${playlist_tracks.position}) - 1` })
        .where(and(eq(playlist_tracks.playlist_id, playlistId), sql`${playlist_tracks.position} < 0`));

      const [updatedPlaylist] = await tx.update(playlists)
        .set({ updated_at: new Date() })
        .where(eq(playlists.id, playlistId))
        .returning();

      return this.detailFromRow(updatedPlaylist!, tx);
    });
  }

  async reorderTracks(playlistId: number, ownerUserId: number, input: ReorderPlaylistTrackInput[]): Promise<PlaylistDetail | null> {
    return this.database.transaction(async (tx) => {
      const [playlist] = await tx.select()
        .from(playlists)
        .where(and(eq(playlists.id, playlistId), eq(playlists.owner_user_id, ownerUserId)))
        .limit(1);

      if (!playlist) {
        return null;
      }

      const existing = await tx.select()
        .from(playlist_tracks)
        .where(eq(playlist_tracks.playlist_id, playlistId));
      const byId = new Map(existing.map((item) => [String(item.id), item]));

      if (input.length !== existing.length) {
        throw new Error("Reorder payload must include every playlist item exactly once");
      }

      const seen = new Set<string>();
      for (const item of input) {
        if (seen.has(item.itemId) || !byId.has(item.itemId)) {
          throw new Error("Reorder payload contains unknown or duplicate playlist item ids");
        }
        seen.add(item.itemId);
      }

      for (const item of existing) {
        await tx.update(playlist_tracks)
          .set({ position: -item.id })
          .where(eq(playlist_tracks.id, item.id));
      }

      const ordered = [...input].sort((left, right) => left.position - right.position);
      for (const [index, item] of ordered.entries()) {
        await tx.update(playlist_tracks)
          .set({ position: index + 1 })
          .where(eq(playlist_tracks.id, Number.parseInt(item.itemId, 10)));
      }

      const [updatedPlaylist] = await tx.update(playlists)
        .set({ updated_at: new Date() })
        .where(eq(playlists.id, playlistId))
        .returning();

      return this.detailFromRow(updatedPlaylist!, tx);
    });
  }

  private async detailFromRow(row: PlaylistRow, database: Pick<Database, "select"> = this.database): Promise<PlaylistDetail> {
    const tracks = await database
      .select()
      .from(playlist_tracks)
      .where(eq(playlist_tracks.playlist_id, row.id))
      .orderBy(asc(playlist_tracks.position));
    const artists = tracks.length > 0
      ? await database
          .select()
          .from(playlist_track_artists)
          .where(inArray(playlist_track_artists.playlist_track_id, tracks.map((track) => track.id)))
          .orderBy(asc(playlist_track_artists.playlist_track_id), asc(playlist_track_artists.position))
      : [];
    const artistsByTrackId = new Map<number, PlaylistTrackArtistRow[]>();
    for (const artist of artists) {
      const current = artistsByTrackId.get(artist.playlist_track_id) ?? [];
      current.push(artist);
      artistsByTrackId.set(artist.playlist_track_id, current);
    }

    return {
      ...toPlaylist(row, tracks.length),
      tracks: tracks.map((track) => toPlaylistItem(track, artistsByTrackId.get(track.id) ?? []))
    };
  }
}
