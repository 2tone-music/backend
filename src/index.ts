import { Elysia, status, t } from "elysia";
import { openapi } from "@elysiajs/openapi";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runtimeConfig, soundCloudConfig, turnstileConfig, youtubeConfig } from "./config";
import { db } from "./db/db";
import { runMigrations } from "./db/migrate";
import { authRoutes, AuthRepository, AuthService, AuthorizationService, catalogRoutes, CdnImagesService, downloadRoutes, DownloadService, embedRoutes, GATEWAY_CLOSE_REASONS, gatewayRoutes, GatewayService, LastfmRepository, lastfmRoutes, LastfmService, LibraryRepository, libraryRoutes, LibraryService, playbackHistoryRoutes, PlaybackHistoryRepository, PlaybackHistoryService, playbackRoutes, PlaylistsRepository, playlistsRoutes, PlaylistsService, SoundCloudPlaybackLeaseService, SpekService, spekRoutes, statsRoutes, TidalPlaybackLeaseService, TurnstileService, YouTubePlaybackLeaseService } from "./modules";
import type { AppServices, AppSingleton } from "./core/app-types";
import type { PlaybackAudioMetadataUpdate } from "./modules/playback/core";
import { ProviderRepository } from "./modules/providers/repository";
import { ProviderRegistry } from "./providers";
import { SoundCloudClient, SoundCloudDownloadProviderAdapter, SoundCloudHttpClient } from "./providers/soundcloud";
import { TidalAuthService, TidalBrowseAuthService, TidalClient, TidalDownloadProviderAdapter, TidalHttpClient, TidalPlaybackService } from "./providers/tidal";
import { YouTubeDownloadProviderAdapter, YouTubeMusicClient, YtDlpExtractor, YtMusicHelper } from "./providers/youtube";
import { buildCommit } from "./lib/build-info";
import { customCors } from "./lib/cors";
import { describeError, logger } from "./lib/logger";

export const version = runtimeConfig.apiVersion;
const playbackTestHtmlPath = join(import.meta.dir, "..", "playback-test.html");
const generatingOpenApi = process.env.OPENAPI_GENERATE === "1";

const authRepository = new AuthRepository(db);
const authService = new AuthService(authRepository);
const gatewayService = new GatewayService(authService);
const publishAudioMetadataUpdate = (update: PlaybackAudioMetadataUpdate) => {
  gatewayService.publishToUser(update.userId, {
    op: "playback.audioMetadata.updated",
    provider: update.provider,
    leaseToken: update.leaseToken,
    trackId: update.trackId,
    metadata: update.metadata
  });
};
const turnstileService = new TurnstileService(turnstileConfig);
const lastfmRepository = new LastfmRepository(db);
const lastfmService = new LastfmService(lastfmRepository);
const authorizationService = new AuthorizationService();
const providerRepository = new ProviderRepository(db);
const tidalAccountAuth = new TidalAuthService(providerRepository);
const tidalBrowseAuth = new TidalBrowseAuthService();
const tidalHttpClient = new TidalHttpClient(tidalAccountAuth, tidalBrowseAuth);
const tidalClient = new TidalClient(tidalHttpClient);
const tidalPlaybackService = new TidalPlaybackService(tidalAccountAuth);
const tidalPlaybackLeaseService = new TidalPlaybackLeaseService(tidalPlaybackService, publishAudioMetadataUpdate);
const tidalDownloadAdapter = new TidalDownloadProviderAdapter(tidalClient, tidalPlaybackLeaseService);
const soundCloudHttpClient = new SoundCloudHttpClient(soundCloudConfig);
const soundCloudClient = new SoundCloudClient(soundCloudHttpClient);
const soundCloudPlaybackLeaseService = new SoundCloudPlaybackLeaseService(soundCloudClient, publishAudioMetadataUpdate);
const soundCloudDownloadAdapter = new SoundCloudDownloadProviderAdapter(soundCloudClient, soundCloudPlaybackLeaseService);
const youtubeExtractor = new YtDlpExtractor(youtubeConfig);
const youtubeMusicHelper = new YtMusicHelper(youtubeConfig);
const youtubeClient = new YouTubeMusicClient(youtubeMusicHelper, youtubeExtractor, youtubeConfig);
const youtubePlaybackLeaseService = new YouTubePlaybackLeaseService(youtubeExtractor, youtubeConfig.preferredFormat, publishAudioMetadataUpdate);
const youtubeDownloadAdapter = new YouTubeDownloadProviderAdapter(youtubeClient, youtubeExtractor, youtubeConfig);
const providerRegistry = new ProviderRegistry(
  {
    tidal: tidalClient,
    soundcloud: soundCloudClient,
    youtube: youtubeClient
  },
  {
    tidal: tidalPlaybackLeaseService,
    soundcloud: soundCloudPlaybackLeaseService,
    youtube: youtubePlaybackLeaseService
  },
  {
    tidal: tidalDownloadAdapter,
    soundcloud: soundCloudDownloadAdapter,
    youtube: youtubeDownloadAdapter
  }
);
const downloadService = new DownloadService(authService, authorizationService, providerRegistry);
const libraryRepository = new LibraryRepository(db);
const libraryService = new LibraryService(libraryRepository, providerRegistry);
const playbackHistoryRepository = new PlaybackHistoryRepository(db);
const playbackHistoryService = new PlaybackHistoryService(playbackHistoryRepository, providerRegistry);
const cdnImagesService = new CdnImagesService();
const playlistsRepository = new PlaylistsRepository(db);
const playlistsService = new PlaylistsService(playlistsRepository, providerRegistry, cdnImagesService);
const spekService = new SpekService();
authService.onUserSessionsRevoked((userId) => gatewayService.kickUser(userId, GATEWAY_CLOSE_REASONS.banned));

const services: AppServices = {
  authorizationService,
  authService,
  cdnImagesService,
  turnstileService,
  downloadService,
  gatewayService,
  lastfmService,
  libraryService,
  playbackHistoryService,
  playlistsService,
  spekService,
  providerRegistry
};

function isAllowedBrowserOrigin(origin: string) {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }

  const hostname = url.hostname.toLowerCase();
  if (runtimeConfig.devMode && (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]")) {
    return true;
  }

  return runtimeConfig.corsAllowedBrowserOriginSuffixes.some((suffix) => {
    const normalizedSuffix = suffix.toLowerCase();
    return hostname === normalizedSuffix || hostname.endsWith(`.${normalizedSuffix}`);
  });
}

export const app = new Elysia<"", AppSingleton>({
  normalize: "exactMirror",
  websocket: {
    idleTimeout: 120,
    maxPayloadLength: 16 * 1024
  }
})
  .use(openapi({
    path: "/openapi",
    specPath: "/openapi/json",
    documentation: {
      info: {
        title: "2tone API",
        version
      }
    },
    exclude: {
      paths: [
        "/gateway",
        "/playback-test",
        "/auth/admin/users",
        "/auth/admin/users/:id/role",
        "/auth/admin/users/:id/ban",
        "/auth/admin/bans",
        "/auth/bot/admin/bans",
        "/auth/bot/admin/bans/discord",
        "/auth/bot/admin/users",
        "/auth/bot/admin/users/by-discord/:discordId",
        "/auth/bot/admin/users/by-discord/:discordId/role",
        "/auth/bot/users/by-discord/:discordId/link-status",
        "/auth/bot/me",
        "/catalog/bot/search",
        "/catalog/bot/albums/:id/tracks",
        "/catalog/bot/artists/:id/tracks",
        "/downloads/bot/jobs",
        "/downloads/bot/jobs/:id",
        "/downloads/bot/files/:id",
        "/embeds/:prefix/:type/:id",
        "/embeds/:prefix/:type/:id/:slug",
        "/playback/:provider/leases/:token/manifest",
        "/playback/:provider/leases/:token/manifest.m3u8",
        "/playback/:provider/leases/:token/content/:contentToken",
        "/spek/bot/render",
        "/stats/playback/:provider",
        "/stats/playback/:provider/cache",
        "/stats/playback/tidal",
        "/stats/playback/tidal/cache"
      ]
    }
  }))
  .use(customCors({
    isAllowedOrigin: isAllowedBrowserOrigin
  }))
  .onError(({ code, error, set }) => {
    if (code === "VALIDATION" || code === "NOT_FOUND") {
      return;
    }

    logger.error("Unhandled request error", {
      code,
      error: describeError(error)
    });

    set.status = 500;
    return { detail: "Internal server error" };
  })
  .get("/", () => {
    return status(200, {
      detail: "hi",
      version,
      commit: buildCommit
    });
  }, {
    response: {
      200: t.Object({
        detail: t.String(),
        version: t.String(),
        commit: t.String()
      })
    }
  })
  .get("/playback-test", () => {
    try {
      return new Response(readFileSync(playbackTestHtmlPath, "utf8"), {
        headers: {
          "content-type": "text/html; charset=utf-8"
        }
      });
    } catch {
      return status(404, { detail: "Playback test page is not installed" });
    }
  })
  .decorate("services", services)
  .use(gatewayRoutes)
  .use(authRoutes)
  .use(lastfmRoutes)
  .use(downloadRoutes)
  .use(embedRoutes)
  .use(libraryRoutes)
  .use(catalogRoutes)
  .use(playbackRoutes)
  .use(playbackHistoryRoutes)
  .use(playlistsRoutes)
  .use(statsRoutes)
  .use(spekRoutes);

if (!generatingOpenApi) {
  await runMigrations();

  app.listen({
    hostname: runtimeConfig.host,
    port: runtimeConfig.port
  });

  if (app.server) {
    gatewayService.bind(app.server);
  }

  logger.info("Server started", {
    host: app.server?.hostname,
    port: app.server?.port
  });
}

export type App = typeof app;
