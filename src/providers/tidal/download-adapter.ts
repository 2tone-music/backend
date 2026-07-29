import type { TidalClient } from "./client";
import type { TidalTrackManifestFormat } from "./types";
import type { TidalPlaybackLeaseService } from "../../modules/playback/tidal/service";
import type { CreateDownloadLeaseInput, DownloadProviderAdapter, DownloadQuality, ParsedDownloadSource } from "../../modules/downloads/provider-adapter";

function parseTidalTrackId(input: string) {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) {
    return trimmed;
  }

  const directTrackMatch = trimmed.match(/\/track\/(\d+)(?:\/u)?(?:$|[/?#])/i);
  if (directTrackMatch?.[1]) {
    return directTrackMatch[1];
  }

  try {
    const url = new URL(trimmed);
    const parts = url.pathname.split("/").filter(Boolean);
    const trackIndex = parts.findIndex((p) => p === "track");
    if (trackIndex >= 0 && parts[trackIndex + 1] && /^\d+$/.test(parts[trackIndex + 1])) {
      return parts[trackIndex + 1];
    }

    if (
      parts.length >= 3
      && parts[parts.length - 1]?.toLowerCase() === "u"
      && /^\d+$/.test(parts[parts.length - 2] ?? "")
      && parts[parts.length - 3]?.toLowerCase() === "track"
    ) {
      return parts[parts.length - 2] ?? null;
    }
  } catch {
    return null;
  }

  return null;
}

function parseTidalAlbumId(input: string) {
  const trimmed = input.trim();
  if (/^\d+$/.test(trimmed)) {
    return trimmed;
  }

  const directAlbumMatch = trimmed.match(/\/album\/(\d+)(?:\/u)?(?:$|[/?#])/i);
  if (directAlbumMatch?.[1]) {
    return directAlbumMatch[1];
  }

  try {
    const url = new URL(trimmed);
    const parts = url.pathname.split("/").filter(Boolean);
    const albumIndex = parts.findIndex((p) => p === "album");
    if (albumIndex >= 0 && parts[albumIndex + 1] && /^\d+$/.test(parts[albumIndex + 1])) {
      return parts[albumIndex + 1];
    }

    if (
      parts.length >= 3
      && parts[parts.length - 1]?.toLowerCase() === "u"
      && /^\d+$/.test(parts[parts.length - 2] ?? "")
      && parts[parts.length - 3]?.toLowerCase() === "album"
    ) {
      return parts[parts.length - 2] ?? null;
    }
  } catch {
    return null;
  }

  return null;
}

function qualityToFormats(q: DownloadQuality): TidalTrackManifestFormat[] {
  if (q === "LOW") return ["HEAACV1"];
  if (q === "HIGH") return ["AACLC"];
  if (q === "LOSSLESS") return ["FLAC"];
  return ["FLAC_HIRES", "FLAC"];
}

export class TidalDownloadProviderAdapter implements DownloadProviderAdapter {
  readonly provider = "tidal" as const;

  constructor(
    private readonly tidalClient: TidalClient,
    private readonly tidalPlaybackLeaseService: TidalPlaybackLeaseService
  ) {}

  parseSource(input: string): ParsedDownloadSource | null {
    const trackId = parseTidalTrackId(input);
    if (trackId) {
      return { kind: "track", id: trackId };
    }

    const albumId = parseTidalAlbumId(input);
    if (albumId) {
      return { kind: "album", id: albumId };
    }

    return null;
  }

  async getAlbumTracks(albumId: string) {
    const tracks = await this.tidalClient.getAlbumTracks(albumId);
    return tracks.data.map((track) => ({
      id: track.ref.id,
      title: track.title
    }));
  }

  getTrack(trackId: string) {
    return this.tidalClient.getTrack(trackId);
  }

  async createTrackDownloadLease(input: CreateDownloadLeaseInput) {
    return this.createLease(input, false);
  }

  async prepareTrackDownloadLease(input: CreateDownloadLeaseInput) {
    return this.createLease(input, true);
  }

  private async createLease(input: CreateDownloadLeaseInput, warmed: boolean) {
    const request = {
      manifestType: "HLS",
      usage: "DOWNLOAD",
      formats: qualityToFormats(input.quality),
      adaptive: false
    } as const;
    const lease = warmed
      ? await this.tidalPlaybackLeaseService.createWarmedTrackDownloadLease({
          userId: input.userId,
          clientIp: input.clientIp,
          trackId: input.trackId,
          request
        })
      : await this.tidalPlaybackLeaseService.createTrackLease({
        userId: input.userId,
        clientIp: input.clientIp,
        trackId: input.trackId,
        request
      });

    return {
      manifestUrl: lease.manifestUrl,
      trackPresentation: lease.trackPresentation,
      previewReason: lease.previewReason,
      formats: lease.formats
    };
  }
}
