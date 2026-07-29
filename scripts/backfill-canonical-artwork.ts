import { and, asc, eq, isNotNull, isNull, or } from "drizzle-orm";
import { soundCloudConfig, youtubeConfig } from "../src/config";
import { db, postgresClient } from "../src/db/db";
import { media_albums, media_tracks } from "../src/db/schema";
import { CatalogSnapshotRepository } from "../src/modules/catalog-snapshots/repository";
import { ProviderRepository } from "../src/modules/providers/repository";
import type { CatalogProviderClient, ProviderName } from "../src/providers";
import {
  SoundCloudClient,
  SoundCloudHttpClient,
  YouTubeMusicClient,
  YtDlpExtractor,
  YtMusicHelper
} from "../src/providers";
import { TidalAuthService, TidalBrowseAuthService, TidalClient, TidalHttpClient } from "../src/providers/tidal";
import type { ImageRef, TrackSummary } from "../src/types/media";

const limit = Math.min(Math.max(Number.parseInt(process.env.LIMIT ?? "500", 10) || 500, 1), 5_000);
const concurrency = Math.min(Math.max(Number.parseInt(process.env.CONCURRENCY ?? "4", 10) || 4, 1), 12);

function hasImage(image?: ImageRef) {
  return Boolean(image?.url || image?.artworkId);
}

async function hydrateAlbumImage(client: CatalogProviderClient, track: TrackSummary) {
  if (!track.album?.ref.id || hasImage(track.album.image)) return track;

  const album = await client.getAlbum(track.album.ref.id).catch(() => null);
  if (!album?.image) return track;

  return {
    ...track,
    image: track.image ?? album.image,
    album: {
      ...album,
      ...track.album,
      artists: track.album.artists ?? album.artists,
      image: album.image
    }
  };
}

function clients() {
  const providerRepository = new ProviderRepository(db);
  const tidal = new TidalClient(new TidalHttpClient(
    new TidalAuthService(providerRepository),
    new TidalBrowseAuthService()
  ));
  const soundcloud = new SoundCloudClient(new SoundCloudHttpClient(soundCloudConfig));
  const extractor = new YtDlpExtractor(youtubeConfig);
  const youtubeHelper = new YtMusicHelper(youtubeConfig);
  const youtube = new YouTubeMusicClient(youtubeHelper, extractor, youtubeConfig);
  return {
    catalogClients: { tidal, soundcloud, youtube } satisfies Record<ProviderName, CatalogProviderClient>,
    close: () => youtubeHelper.close()
  };
}

async function main() {
  const rows = await db.select({ track: media_tracks })
    .from(media_tracks)
    .leftJoin(media_albums, eq(media_tracks.album_id, media_albums.id))
    .where(or(
      and(isNull(media_tracks.image_url), isNull(media_tracks.image_artwork_id)),
      and(
        isNotNull(media_tracks.album_id),
        isNull(media_albums.image_url),
        isNull(media_albums.image_artwork_id)
      )
    ))
    .orderBy(asc(media_tracks.id))
    .limit(limit);

  if (rows.length === 0) {
    console.log("No canonical tracks need artwork enrichment.");
    return;
  }

  const providerClients = clients();
  const catalogClients = providerClients.catalogClients;
  const snapshots = new CatalogSnapshotRepository();
  let updated = 0;
  let unavailable = 0;

  try {
    for (let index = 0; index < rows.length; index += concurrency) {
      const batch = rows.slice(index, index + concurrency);
      const results = await Promise.all(batch.map(async ({ track }) => {
      try {
        const resolved = await catalogClients[track.provider as ProviderName].getTrack(track.provider_track_id);
        const hydrated = await hydrateAlbumImage(catalogClients[track.provider as ProviderName], resolved);
        if (!hasImage(hydrated.image) && !hasImage(hydrated.album?.image)) return false;
        await db.transaction((tx) => snapshots.upsertTrack(tx, hydrated));
        return true;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`Could not resolve ${track.provider}:${track.provider_track_id}: ${message}`);
        unavailable += 1;
        return false;
      }
      }));
      updated += results.filter(Boolean).length;
      console.log(`Processed ${Math.min(index + batch.length, rows.length)}/${rows.length}`);
    }
  } finally {
    providerClients.close();
  }

  console.log(`Artwork enrichment complete: ${updated} updated, ${unavailable} provider failures, ${rows.length - updated - unavailable} still had no artwork upstream.`);
  if (rows.length === limit) {
    console.log("More candidates may remain; run the command again to continue.");
  }
}

try {
  await main();
} finally {
  await postgresClient.end();
}
