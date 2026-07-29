import type { CreateDownloadLeaseInput, DownloadAlbumTrack, DownloadProviderAdapter, ParsedDownloadSource } from "../../modules/downloads/provider-adapter";
import type { SoundCloudPlaybackLeaseService } from "../../modules/playback/soundcloud";
import type { SoundCloudClient } from "./client";

function parseSoundCloudTrackSource(input: string) {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) {
    return trimmed;
  }

  try {
    const url = new URL(trimmed);
    const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    if (hostname === "api.soundcloud.com" || hostname === "api-v2.soundcloud.com") {
      const id = url.pathname.match(/\/tracks\/(?:soundcloud%3Atracks%3A)?(\d+)/i)?.[1];
      if (id) {
        return id;
      }
    }

    if (hostname === "soundcloud.com" && url.pathname.split("/").filter(Boolean).length >= 2) {
      return url.toString();
    }
  } catch {
    return null;
  }

  return null;
}

function parseSoundCloudPlaylistSource(input: string) {
  const trimmed = input.trim();

  try {
    const url = new URL(trimmed);
    const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    if (hostname === "api.soundcloud.com" || hostname === "api-v2.soundcloud.com") {
      const id = url.pathname.match(/\/playlists\/(?:soundcloud%3Aplaylists%3A)?(\d+)/i)?.[1];
      if (id) {
        return id;
      }
    }

    const parts = url.pathname.split("/").filter(Boolean);
    if (hostname === "soundcloud.com" && parts.length >= 3 && parts[1] === "sets") {
      return url.toString();
    }
  } catch {
    return null;
  }

  return null;
}

export class SoundCloudDownloadProviderAdapter implements DownloadProviderAdapter {
  readonly provider = "soundcloud" as const;

  constructor(
    private readonly soundCloudClient: SoundCloudClient,
    private readonly playbackLeaseService: SoundCloudPlaybackLeaseService
  ) {}

  parseSource(input: string): ParsedDownloadSource | null {
    const playlistSource = parseSoundCloudPlaylistSource(input);
    if (playlistSource) {
      return {
        kind: "album",
        id: playlistSource
      };
    }

    const trackSource = parseSoundCloudTrackSource(input);
    if (!trackSource) {
      return null;
    }

    return {
      kind: "track",
      id: trackSource
    };
  }

  async getAlbumTracks(albumIdOrUrl: string): Promise<DownloadAlbumTrack[]> {
    const playlistId = await this.resolvePlaylistId(albumIdOrUrl);
    const tracks = await this.soundCloudClient.getAlbumTracks(playlistId);
    return tracks.data.map((track) => ({
      id: track.ref.id,
      title: track.title
    }));
  }

  async getTrack(trackIdOrUrl: string) {
    const track = await this.soundCloudClient.resolveTrackInput(trackIdOrUrl);
    return this.soundCloudClient.getTrack(String(track.id));
  }

  async createTrackDownloadLease(input: CreateDownloadLeaseInput) {
    const track = await this.soundCloudClient.resolveTrackInput(input.trackId);
    const lease = await this.playbackLeaseService.createTrackLease({
      userId: input.userId,
      clientIp: input.clientIp,
      trackId: String(track.id),
      preferOriginalDownload:
        input.allowOriginalDownload === true && (input.quality === "LOSSLESS" || input.quality === "HIRES")
    });

    return {
      manifestUrl: lease.manifestUrl,
      requestHeaders: "",
      formats: [lease.format ?? "aac_160k"]
    };
  }

  private async resolvePlaylistId(input: string) {
    if (/^\d+$/.test(input.trim())) {
      return input.trim();
    }

    const response = await this.soundCloudClient.resolveInput(input);
    if (response.kind !== "playlist" || typeof response.id !== "number") {
      throw new Error(`SoundCloud URL did not resolve to a playlist: ${input}`);
    }

    return String(response.id);
  }
}
