import type { AuthService } from "../modules/auth/service";
import type { TurnstileService } from "../modules/auth/turnstile";
import type { DownloadService } from "../modules/downloads/service";
import type { GatewayService } from "../modules/gateway/service";
import type { LastfmService } from "../modules/lastfm/service";
import type { SpekService } from "../modules/spek/service";
import type { ProviderRegistry } from "../providers";
import type { AuthorizationService } from "../modules/authorization";
import type { LibraryService } from "../modules/library/service";
import type { PlaybackHistoryService } from "../modules/playback-history/service";
import type { PlaylistsService } from "../modules/playlists/service";
import type { CdnImagesService } from "../modules/cdn-images/service";

export type AppServices = {
  authorizationService: AuthorizationService
  authService: AuthService
  cdnImagesService: CdnImagesService
  turnstileService: TurnstileService
  downloadService: DownloadService
  gatewayService: GatewayService
  lastfmService: LastfmService
  libraryService: LibraryService
  playbackHistoryService: PlaybackHistoryService
  playlistsService: PlaylistsService
  spekService: SpekService
  providerRegistry: ProviderRegistry
}

export type AppDecorators = {
  services: AppServices
}

export type AppSingleton = {
  decorator: AppDecorators
  store: {}
  derive: {}
  resolve: {}
}
