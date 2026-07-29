import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { soundCloudConfig, youtubeConfig } from "../src/config";
import { db, postgresClient } from "../src/db/db";
import { liked_tracks } from "../src/db/schema";
import { ProviderRepository } from "../src/modules/providers/repository";
import type { CatalogProviderClient, ProviderName } from "../src/providers";
import { SoundCloudClient, SoundCloudHttpClient } from "../src/providers/soundcloud";
import { TidalAuthService, TidalBrowseAuthService, TidalClient, TidalHttpClient } from "../src/providers/tidal";
import { YouTubeMusicClient, YtDlpExtractor, YtMusicHelper } from "../src/providers/youtube";
import type { ImageRef } from "../src/types/media";

type BackfillOptions = {
  dryRun: boolean;
  limit?: number;
};

function parseOptions(): BackfillOptions {
  const args = process.argv.slice(2);
  const limitArg = args.find((arg) => arg.startsWith("--limit="))?.slice("--limit=".length);
  const parsedLimit = limitArg ? Number.parseInt(limitArg, 10) : undefined;

  return {
    dryRun: args.includes("--dry-run"),
    limit: parsedLimit && Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : undefined
  };
}

function hasImage(image?: ImageRef) {
  return Boolean(image?.url || image?.artworkId);
}

function createCatalogClients(): Record<ProviderName, CatalogProviderClient> {
  const providerRepository = new ProviderRepository(db);
  const tidalAccountAuth = new TidalAuthService(providerRepository);
  const tidalBrowseAuth = new TidalBrowseAuthService();
  const tidalHttpClient = new TidalHttpClient(tidalAccountAuth, tidalBrowseAuth);
  const soundCloudHttpClient = new SoundCloudHttpClient(soundCloudConfig);

  const youtubeExtractor = new YtDlpExtractor(youtubeConfig);
  const youtubeHelper = new YtMusicHelper(youtubeConfig);

  return {
    tidal: new TidalClient(tidalHttpClient),
    soundcloud: new SoundCloudClient(soundCloudHttpClient),
    youtube: new YouTubeMusicClient(youtubeHelper, youtubeExtractor, youtubeConfig)
  };
}

async function fetchRows(limit?: number) {
  const query = db
    .select({
      id: liked_tracks.id,
      provider: liked_tracks.provider,
      albumId: liked_tracks.album_id,
      albumTitle: liked_tracks.album_title
    })
    .from(liked_tracks)
    .where(and(
      isNotNull(liked_tracks.album_id),
      isNull(liked_tracks.album_image_url),
      isNull(liked_tracks.album_image_artwork_id)
    ))
    .orderBy(liked_tracks.id);

  return limit ? query.limit(limit) : query;
}

async function main() {
  const options = parseOptions();
  const clients = createCatalogClients();
  const rows = await fetchRows(options.limit);
  let updated = 0;
  let skipped = 0;
  let failed = 0;

  console.log(`Found ${rows.length} liked tracks with album ids and no stored album cover.`);
  if (options.dryRun) {
    console.log("Dry run enabled; no rows will be updated.");
  }

  for (const row of rows) {
    const provider = row.provider as ProviderName;
    const albumId = row.albumId;

    if (!albumId || (provider !== "tidal" && provider !== "soundcloud")) {
      skipped += 1;
      continue;
    }

    try {
      const album = await clients[provider].getAlbum(albumId);

      if (!hasImage(album.image)) {
        skipped += 1;
        console.log(`skip liked_track:${row.id} ${provider}:${albumId} - album has no cover`);
        continue;
      }

      if (!options.dryRun) {
        await db
          .update(liked_tracks)
          .set({
            album_image_url: album.image?.url ?? null,
            album_image_artwork_id: album.image?.artworkId ?? null,
            album_image_width: album.image?.width ?? null,
            album_image_height: album.image?.height ?? null
          })
          .where(eq(liked_tracks.id, row.id));
      }

      updated += 1;
      console.log(`${options.dryRun ? "would update" : "updated"} liked_track:${row.id} ${provider}:${albumId} ${row.albumTitle ?? album.title}`);
    } catch (error) {
      failed += 1;
      console.warn(`failed liked_track:${row.id} ${provider}:${albumId} - ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  console.log(`Done. ${options.dryRun ? "Would update" : "Updated"} ${updated}; skipped ${skipped}; failed ${failed}.`);
}

main()
  .catch((error) => {
    console.error(`Backfill failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await postgresClient.end();
  });
