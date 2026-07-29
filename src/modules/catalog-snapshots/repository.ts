import { sql } from "drizzle-orm";
import type { db } from "../../db/db";
import { media_albums, media_artists, media_track_artists, media_tracks } from "../../db/schema";
import type { TrackSummary } from "../../types/media";

type DatabaseLike = Pick<typeof db, "insert">;

export class CatalogSnapshotRepository {
  async upsertTrack(database: DatabaseLike, track: TrackSummary): Promise<number> {
    const now = new Date();
    let albumId: number | null = null;
    const albumImage = track.album?.image ?? track.image;
    const trackImage = track.image ?? track.album?.image;

    if (track.album?.ref.id && track.album.title) {
      const album = track.album;
      const [storedAlbum] = await database.insert(media_albums)
        .values({
          provider: album.ref.provider,
          provider_album_id: album.ref.id,
          provider_url: album.ref.url ?? null,
          title: album.title,
          image_url: albumImage?.url ?? null,
          image_artwork_id: albumImage?.artworkId ?? null,
          image_width: albumImage?.width ?? null,
          image_height: albumImage?.height ?? null,
          album_type: album.albumType ?? null,
          release_date: album.releaseDate ?? null,
          duration_ms: album.durationMs ?? null,
          number_of_items: album.numberOfItems ?? null,
          copyright: album.copyright ?? null,
          metadata_updated_at: now,
          last_seen_at: now
        })
        .onConflictDoUpdate({
          target: [media_albums.provider, media_albums.provider_album_id],
          set: {
            provider_url: sql`coalesce(excluded.provider_url, ${media_albums.provider_url})`,
            title: sql`excluded.title`,
            image_url: sql`coalesce(excluded.image_url, ${media_albums.image_url})`,
            image_artwork_id: sql`coalesce(excluded.image_artwork_id, ${media_albums.image_artwork_id})`,
            image_width: sql`coalesce(excluded.image_width, ${media_albums.image_width})`,
            image_height: sql`coalesce(excluded.image_height, ${media_albums.image_height})`,
            album_type: sql`coalesce(excluded.album_type, ${media_albums.album_type})`,
            release_date: sql`coalesce(excluded.release_date, ${media_albums.release_date})`,
            duration_ms: sql`coalesce(excluded.duration_ms, ${media_albums.duration_ms})`,
            number_of_items: sql`coalesce(excluded.number_of_items, ${media_albums.number_of_items})`,
            copyright: sql`coalesce(excluded.copyright, ${media_albums.copyright})`,
            metadata_updated_at: now,
            last_seen_at: now
          }
        })
        .returning({ id: media_albums.id });
      albumId = storedAlbum!.id;
    }

    const [storedTrack] = await database.insert(media_tracks)
      .values({
        provider: track.ref.provider,
        provider_track_id: track.ref.id,
        provider_url: track.ref.url ?? null,
        title: track.title,
        duration_ms: track.durationMs ?? null,
        explicit: track.explicit ?? null,
        image_url: trackImage?.url ?? null,
        image_artwork_id: trackImage?.artworkId ?? null,
        image_width: trackImage?.width ?? null,
        image_height: trackImage?.height ?? null,
        popularity: track.popularity ?? null,
        stat_plays: track.stats?.plays ?? null,
        stat_likes: track.stats?.likes ?? null,
        stat_reposts: track.stats?.reposts ?? null,
        stat_comments: track.stats?.comments ?? null,
        version: track.version ?? null,
        description: track.description ?? null,
        release_date: track.releaseDate ?? null,
        genre: track.genre ?? null,
        isrc: track.isrc ?? null,
        copyright: track.copyright ?? null,
        bpm: track.bpm ?? null,
        musical_key: track.key ?? null,
        key_scale: track.keyScale ?? null,
        access_type: track.accessType ?? null,
        availability: track.availability?.length ? track.availability : null,
        media_tags: track.mediaTags?.length ? track.mediaTags : null,
        external_links: track.externalLinks?.map((link) => link.url).filter(Boolean) ?? null,
        provider_created_at: track.createdAt ?? null,
        album_id: albumId,
        metadata_updated_at: now,
        last_seen_at: now
      })
      .onConflictDoUpdate({
        target: [media_tracks.provider, media_tracks.provider_track_id],
        set: {
          provider_url: sql`coalesce(excluded.provider_url, ${media_tracks.provider_url})`,
          title: sql`excluded.title`,
          duration_ms: sql`coalesce(excluded.duration_ms, ${media_tracks.duration_ms})`,
          explicit: sql`coalesce(excluded.explicit, ${media_tracks.explicit})`,
          image_url: sql`coalesce(excluded.image_url, ${media_tracks.image_url})`,
          image_artwork_id: sql`coalesce(excluded.image_artwork_id, ${media_tracks.image_artwork_id})`,
          image_width: sql`coalesce(excluded.image_width, ${media_tracks.image_width})`,
          image_height: sql`coalesce(excluded.image_height, ${media_tracks.image_height})`,
          popularity: sql`coalesce(excluded.popularity, ${media_tracks.popularity})`,
          stat_plays: sql`coalesce(excluded.stat_plays, ${media_tracks.stat_plays})`,
          stat_likes: sql`coalesce(excluded.stat_likes, ${media_tracks.stat_likes})`,
          stat_reposts: sql`coalesce(excluded.stat_reposts, ${media_tracks.stat_reposts})`,
          stat_comments: sql`coalesce(excluded.stat_comments, ${media_tracks.stat_comments})`,
          version: sql`coalesce(excluded.version, ${media_tracks.version})`,
          description: sql`coalesce(excluded.description, ${media_tracks.description})`,
          release_date: sql`coalesce(excluded.release_date, ${media_tracks.release_date})`,
          genre: sql`coalesce(excluded.genre, ${media_tracks.genre})`,
          isrc: sql`coalesce(excluded.isrc, ${media_tracks.isrc})`,
          copyright: sql`coalesce(excluded.copyright, ${media_tracks.copyright})`,
          bpm: sql`coalesce(excluded.bpm, ${media_tracks.bpm})`,
          musical_key: sql`coalesce(excluded.musical_key, ${media_tracks.musical_key})`,
          key_scale: sql`coalesce(excluded.key_scale, ${media_tracks.key_scale})`,
          access_type: sql`coalesce(excluded.access_type, ${media_tracks.access_type})`,
          availability: sql`coalesce(excluded.availability, ${media_tracks.availability})`,
          media_tags: sql`coalesce(excluded.media_tags, ${media_tracks.media_tags})`,
          external_links: sql`coalesce(excluded.external_links, ${media_tracks.external_links})`,
          provider_created_at: sql`coalesce(excluded.provider_created_at, ${media_tracks.provider_created_at})`,
          album_id: sql`coalesce(excluded.album_id, ${media_tracks.album_id})`,
          metadata_updated_at: now,
          last_seen_at: now
        }
      })
      .returning({ id: media_tracks.id });
    const trackId = storedTrack!.id;

    if (track.artists !== undefined) {
      for (const [index, artist] of track.artists.entries()) {
        const [storedArtist] = await database.insert(media_artists)
          .values({
            provider: artist.ref.provider,
            provider_artist_id: artist.ref.id,
            provider_url: artist.ref.url ?? null,
            name: artist.name,
            image_url: artist.image?.url ?? null,
            image_artwork_id: artist.image?.artworkId ?? null,
            image_width: artist.image?.width ?? null,
            image_height: artist.image?.height ?? null,
            handle: artist.handle ?? null,
            popularity: artist.popularity ?? null,
            stat_followers: artist.stats?.followers ?? null,
            spotlighted: artist.spotlighted ?? null,
            metadata_updated_at: now,
            last_seen_at: now
          })
          .onConflictDoUpdate({
            target: [media_artists.provider, media_artists.provider_artist_id],
            set: {
              provider_url: sql`coalesce(excluded.provider_url, ${media_artists.provider_url})`,
              name: sql`excluded.name`,
              image_url: sql`coalesce(excluded.image_url, ${media_artists.image_url})`,
              image_artwork_id: sql`coalesce(excluded.image_artwork_id, ${media_artists.image_artwork_id})`,
              image_width: sql`coalesce(excluded.image_width, ${media_artists.image_width})`,
              image_height: sql`coalesce(excluded.image_height, ${media_artists.image_height})`,
              handle: sql`coalesce(excluded.handle, ${media_artists.handle})`,
              popularity: sql`coalesce(excluded.popularity, ${media_artists.popularity})`,
              stat_followers: sql`coalesce(excluded.stat_followers, ${media_artists.stat_followers})`,
              spotlighted: sql`coalesce(excluded.spotlighted, ${media_artists.spotlighted})`,
              metadata_updated_at: now,
              last_seen_at: now
            }
          })
          .returning({ id: media_artists.id });
        await database.insert(media_track_artists).values({
          track_id: trackId,
          artist_id: storedArtist!.id,
          position: index + 1
        }).onConflictDoNothing({
          target: [media_track_artists.track_id, media_track_artists.position]
        });
      }
    }

    return trackId;
  }
}
