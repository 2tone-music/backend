import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import type { db } from "../../db/db";
import { playback_history, playback_history_artists, users } from "../../db/schema";
import { artistsToSnapshotRows, trackFromSnapshotRow, trackToSnapshotColumns } from "../media-snapshots";
import { CatalogSnapshotRepository } from "../catalog-snapshots/repository";
import type { ProviderName } from "../../providers";
import type { TrackSummary } from "../../types/media";
import type {
  PlaybackHistoryDateRange,
  PlaybackHistoryEntry,
  PlaybackHistoryProviderAggregate,
  PlaybackHistoryStats,
  PlaybackHistorySummary,
  PlaybackHistoryTopArtist,
  PlaybackHistoryTopTrack
} from "./types";

type Database = typeof db;
type PlaybackHistoryRow = typeof playback_history.$inferSelect;
type PlaybackHistoryArtistRow = typeof playback_history_artists.$inferSelect;

export type PlaybackHistoryWrite = {
  userId: number;
  playbackSessionId: string;
  provider: ProviderName;
  providerTrackId: string;
  track: TrackSummary;
  startedAt: Date;
  completedAt: Date | null;
  listenedMs: number;
  durationMs: number;
  countedAsPlay: boolean;
  source?: string | null;
};

function toIso(value: Date | string) {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toEntry(row: PlaybackHistoryRow, artists: PlaybackHistoryArtistRow[]): PlaybackHistoryEntry {
  return {
    id: String(row.id),
    playbackSessionId: row.playback_session_id,
    provider: row.provider as ProviderName,
    providerTrackId: row.provider_track_id,
    track: trackFromSnapshotRow(row, artists),
    startedAt: toIso(row.started_at),
    completedAt: row.completed_at ? toIso(row.completed_at) : null,
    listenedMs: row.listened_ms,
    durationMs: row.duration_ms,
    countedAsPlay: row.counted_as_play,
    source: row.source
  };
}

export class PlaybackHistoryRepository {
  private readonly catalogSnapshots = new CatalogSnapshotRepository();

  constructor(private readonly database: Database) {}

  async setHistoryEnabled(userId: number, enabled: boolean) {
    const [row] = await this.database.update(users)
      .set({
        playback_history_enabled: enabled,
        updated_at: new Date()
      })
      .where(eq(users.id, userId))
      .returning({ playbackHistoryEnabled: users.playback_history_enabled });

    return row?.playbackHistoryEnabled ?? false;
  }

  async flush(rows: PlaybackHistoryWrite[]) {
    if (rows.length === 0) return;

    await this.database.transaction(async (tx) => {
      for (const row of rows) {
        const snapshot = trackToSnapshotColumns(row.track);
        const canonicalTrackId = await this.catalogSnapshots.upsertTrack(tx, row.track);
        const [historyRow] = await tx.insert(playback_history)
          .values({
            user_id: row.userId,
            playback_session_id: row.playbackSessionId,
            track_id: canonicalTrackId,
            ...snapshot,
            started_at: row.startedAt,
            completed_at: row.completedAt,
            listened_ms: row.listenedMs,
            duration_ms: row.durationMs,
            counted_as_play: row.countedAsPlay,
            source: row.source ?? null
          })
          .onConflictDoUpdate({
            target: [playback_history.user_id, playback_history.playback_session_id],
            set: {
              provider_url: snapshot.provider_url,
              track_title: snapshot.track_title,
              track_duration_ms: snapshot.track_duration_ms,
              track_explicit: snapshot.track_explicit,
              track_image_url: snapshot.track_image_url,
              track_image_artwork_id: snapshot.track_image_artwork_id,
              track_image_width: snapshot.track_image_width,
              track_image_height: snapshot.track_image_height,
              track_popularity: snapshot.track_popularity,
              track_stat_plays: snapshot.track_stat_plays,
              track_stat_likes: snapshot.track_stat_likes,
              track_stat_reposts: snapshot.track_stat_reposts,
              track_stat_comments: snapshot.track_stat_comments,
              track_version: snapshot.track_version,
              track_description: snapshot.track_description,
              track_release_date: snapshot.track_release_date,
              track_genre: snapshot.track_genre,
              track_isrc: snapshot.track_isrc,
              track_copyright: snapshot.track_copyright,
              track_bpm: snapshot.track_bpm,
              track_key: snapshot.track_key,
              track_key_scale: snapshot.track_key_scale,
              track_access_type: snapshot.track_access_type,
              track_availability: snapshot.track_availability,
              track_media_tags: snapshot.track_media_tags,
              track_external_links: snapshot.track_external_links,
              track_created_at: snapshot.track_created_at,
              album_provider: snapshot.album_provider,
              album_id: snapshot.album_id,
              album_url: snapshot.album_url,
              album_title: snapshot.album_title,
              album_image_url: snapshot.album_image_url,
              album_image_artwork_id: snapshot.album_image_artwork_id,
              album_image_width: snapshot.album_image_width,
              album_image_height: snapshot.album_image_height,
              album_type: snapshot.album_type,
              album_release_date: snapshot.album_release_date,
              album_duration_ms: snapshot.album_duration_ms,
              album_number_of_items: snapshot.album_number_of_items,
              album_copyright: snapshot.album_copyright,
              completed_at: sql`coalesce(excluded.completed_at, ${playback_history.completed_at})`,
              listened_ms: sql`greatest(${playback_history.listened_ms}, excluded.listened_ms)`,
              duration_ms: row.durationMs,
              counted_as_play: sql`${playback_history.counted_as_play} or excluded.counted_as_play`,
              source: sql`coalesce(excluded.source, ${playback_history.source})`,
              track_id: canonicalTrackId
            }
          })
          .returning();

        await tx.delete(playback_history_artists)
          .where(eq(playback_history_artists.playback_history_id, historyRow!.id));
        const artistRows = artistsToSnapshotRows(row.track.artists).map((artist) => ({
          playback_history_id: historyRow!.id,
          ...artist
        }));
        if (artistRows.length > 0) {
          await tx.insert(playback_history_artists).values(artistRows);
        }
      }
    });
  }

  async recent(userId: number, limit: number): Promise<PlaybackHistoryEntry[]> {
    const rows = await this.database.select()
      .from(playback_history)
      .where(and(eq(playback_history.user_id, userId), eq(playback_history.counted_as_play, true)))
      .orderBy(desc(playback_history.started_at))
      .limit(limit);

    const artistsByHistoryId = await this.artistsByHistoryId(rows);

    return rows.map((row) => toEntry(row, artistsByHistoryId.get(row.id) ?? []));
  }

  async trackStats(userId: number, provider: ProviderName, providerTrackId: string): Promise<PlaybackHistoryStats> {
    const [row] = await this.database
      .select({
        totalPlays: sql<number>`count(*)::int`,
        totalListenedMs: sql<number>`coalesce(sum(${playback_history.listened_ms}), 0)::int`,
        lastPlayedAt: sql<Date | null>`max(${playback_history.started_at})`
      })
      .from(playback_history)
      .where(and(
        eq(playback_history.user_id, userId),
        eq(playback_history.provider, provider),
        eq(playback_history.provider_track_id, providerTrackId),
        eq(playback_history.counted_as_play, true)
      ));

    return {
      provider,
      providerTrackId,
      totalPlays: row?.totalPlays ?? 0,
      totalListenedMs: row?.totalListenedMs ?? 0,
      lastPlayedAt: row?.lastPlayedAt ? toIso(row.lastPlayedAt) : null
    };
  }

  async summary(userId: number, range: PlaybackHistoryDateRange = {}): Promise<PlaybackHistorySummary> {
    const [summaryRow] = await this.database
      .select({
        totalPlays: sql<number>`count(*)::int`,
        totalListenedMs: sql<number>`coalesce(sum(${playback_history.listened_ms}), 0)::int`,
        uniqueTracks: sql<number>`count(distinct (${playback_history.provider} || ':' || ${playback_history.provider_track_id}))::int`,
        firstPlayedAt: sql<Date | null>`min(${playback_history.started_at})`,
        lastPlayedAt: sql<Date | null>`max(${playback_history.started_at})`
      })
      .from(playback_history)
      .where(this.countedFilter(userId, range));

    return {
      totalPlays: summaryRow?.totalPlays ?? 0,
      totalListenedMs: summaryRow?.totalListenedMs ?? 0,
      uniqueTracks: summaryRow?.uniqueTracks ?? 0,
      firstPlayedAt: summaryRow?.firstPlayedAt ? toIso(summaryRow.firstPlayedAt) : null,
      lastPlayedAt: summaryRow?.lastPlayedAt ? toIso(summaryRow.lastPlayedAt) : null,
      byProvider: await this.providerAggregates(userId, range)
    };
  }

  async topTracks(userId: number, limit: number, range: PlaybackHistoryDateRange = {}): Promise<PlaybackHistoryTopTrack[]> {
    const rows = await this.database
      .select({
        provider: playback_history.provider,
        providerTrackId: playback_history.provider_track_id,
        totalPlays: sql<number>`count(*)::int`,
        totalListenedMs: sql<number>`coalesce(sum(${playback_history.listened_ms}), 0)::int`,
        lastPlayedAt: sql<Date | null>`max(${playback_history.started_at})`
      })
      .from(playback_history)
      .where(this.countedFilter(userId, range))
      .groupBy(playback_history.provider, playback_history.provider_track_id)
      .orderBy(desc(sql`count(*)`), desc(sql`coalesce(sum(${playback_history.listened_ms}), 0)`))
      .limit(limit);

    return Promise.all(rows.map(async (row) => ({
      provider: row.provider as ProviderName,
      providerTrackId: row.providerTrackId,
      track: await this.latestTrackSnapshot(userId, row.provider as ProviderName, row.providerTrackId, range),
      totalPlays: row.totalPlays,
      totalListenedMs: row.totalListenedMs,
      lastPlayedAt: row.lastPlayedAt ? toIso(row.lastPlayedAt) : null
    })));
  }

  async topArtists(userId: number, limit: number, range: PlaybackHistoryDateRange = {}): Promise<PlaybackHistoryTopArtist[]> {
    const rows = await this.database.execute(sql`
      select
        a.provider,
        a.provider_artist_id as "providerArtistId",
        coalesce(nullif(a.name, ''), 'Unknown Artist') as "name",
        a.image_url as "imageUrl",
        a.image_artwork_id as "imageArtworkId",
        a.image_width as "imageWidth",
        a.image_height as "imageHeight",
        count(*)::int as "totalPlays",
        coalesce(sum(h.listened_ms), 0)::int as "totalListenedMs",
        count(distinct (h.provider || ':' || h.provider_track_id))::int as "uniqueTracks",
        max(h.started_at) as "lastPlayedAt"
      from ${playback_history} h
      inner join ${playback_history_artists} a on a.playback_history_id = h.id
      where h.user_id = ${userId}
        and h.counted_as_play = true
        ${range.from ? sql`and h.started_at >= ${range.from}` : sql``}
        ${range.to ? sql`and h.started_at <= ${range.to}` : sql``}
      group by a.provider, "providerArtistId", "name", "imageUrl", "imageArtworkId", "imageWidth", "imageHeight"
      order by "totalPlays" desc, "totalListenedMs" desc
      limit ${limit}
    `) as unknown as Array<{
      provider: string;
      providerArtistId: string | null;
      name: string;
      imageUrl: string | null;
      imageArtworkId: string | null;
      imageWidth: number | null;
      imageHeight: number | null;
      totalPlays: number;
      totalListenedMs: number;
      uniqueTracks: number;
      lastPlayedAt: Date | string | null;
    }>;

    return rows.map((row) => ({
      provider: row.provider as ProviderName,
      providerArtistId: row.providerArtistId,
      name: row.name,
      image: row.imageUrl || row.imageArtworkId
        ? {
            url: row.imageUrl ?? undefined,
            artworkId: row.imageArtworkId ?? undefined,
            width: row.imageWidth ?? undefined,
            height: row.imageHeight ?? undefined
          }
        : undefined,
      totalPlays: row.totalPlays,
      totalListenedMs: row.totalListenedMs,
      uniqueTracks: row.uniqueTracks,
      lastPlayedAt: row.lastPlayedAt ? toIso(row.lastPlayedAt) : null
    }));
  }

  private async providerAggregates(userId: number, range: PlaybackHistoryDateRange): Promise<PlaybackHistoryProviderAggregate[]> {
    const rows = await this.database
      .select({
        provider: playback_history.provider,
        totalPlays: sql<number>`count(*)::int`,
        totalListenedMs: sql<number>`coalesce(sum(${playback_history.listened_ms}), 0)::int`,
        uniqueTracks: sql<number>`count(distinct ${playback_history.provider_track_id})::int`
      })
      .from(playback_history)
      .where(this.countedFilter(userId, range))
      .groupBy(playback_history.provider)
      .orderBy(desc(sql`count(*)`));

    return rows.map((row) => ({
      provider: row.provider as ProviderName,
      totalPlays: row.totalPlays,
      totalListenedMs: row.totalListenedMs,
      uniqueTracks: row.uniqueTracks
    }));
  }

  private countedFilter(userId: number, range: PlaybackHistoryDateRange) {
    return and(
      eq(playback_history.user_id, userId),
      eq(playback_history.counted_as_play, true),
      range.from ? gte(playback_history.started_at, range.from) : undefined,
      range.to ? lte(playback_history.started_at, range.to) : undefined
    );
  }

  private async latestTrackSnapshot(userId: number, provider: ProviderName, providerTrackId: string, range: PlaybackHistoryDateRange) {
    const [row] = await this.database.select()
      .from(playback_history)
      .where(and(
        this.countedFilter(userId, range),
        eq(playback_history.provider, provider),
        eq(playback_history.provider_track_id, providerTrackId)
      ))
      .orderBy(desc(playback_history.started_at))
      .limit(1);

    if (!row) {
      return {
        ref: {
          provider,
          id: providerTrackId
        },
        title: "Unknown Track"
      };
    }

    const artistsByHistoryId = await this.artistsByHistoryId([row]);
    return trackFromSnapshotRow(row, artistsByHistoryId.get(row.id) ?? []);
  }

  private async artistsByHistoryId(rows: PlaybackHistoryRow[]) {
    const artists = rows.length > 0
      ? await this.database
          .select()
          .from(playback_history_artists)
          .where(inArray(playback_history_artists.playback_history_id, rows.map((row) => row.id)))
          .orderBy(asc(playback_history_artists.playback_history_id), asc(playback_history_artists.position))
      : [];
    const artistsByHistoryId = new Map<number, PlaybackHistoryArtistRow[]>();
    for (const artist of artists) {
      const current = artistsByHistoryId.get(artist.playback_history_id) ?? [];
      current.push(artist);
      artistsByHistoryId.set(artist.playback_history_id, current);
    }

    return artistsByHistoryId;
  }
}
