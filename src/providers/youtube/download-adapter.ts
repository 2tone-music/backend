import type { YouTubeConfig } from "../../config/youtube";
import type {
  CreateDownloadLeaseInput,
  DownloadAlbumTrack,
  DownloadProviderAdapter,
  DownloadTrackLease,
  ParsedDownloadSource
} from "../../modules/downloads/provider-adapter";
import type { TrackDetail } from "../../types/media";
import { YouTubeMusicClient, parseYouTubeId } from "./client";
import type { YtDlpExtractor } from "./extractor";

function formatRequestHeaders(headers: Record<string, string>) {
  const lines = Object.entries(headers).map(([key, value]) => `${key}: ${value}`);
  return lines.length > 0 ? `${lines.join("\r\n")}\r\n` : "";
}

export class YouTubeDownloadProviderAdapter implements DownloadProviderAdapter {
  readonly provider = "youtube" as const;

  constructor(
    private readonly client: YouTubeMusicClient,
    private readonly extractor: YtDlpExtractor,
    private readonly config: YouTubeConfig
  ) {}

  parseSource(input: string): ParsedDownloadSource | null {
    const parsed = parseYouTubeId(input);
    if (!parsed) {
      return null;
    }
    if (parsed.type === "track") {
      return { kind: "track", id: parsed.id };
    }
    if (parsed.type === "album" || parsed.type === "playlist") {
      return { kind: "album", id: parsed.id };
    }
    return null;
  }

  async getAlbumTracks(albumId: string): Promise<DownloadAlbumTrack[]> {
    const album = await this.client.getAlbum(albumId);
    return (album.tracks ?? [])
      .filter((track) => Boolean(track.ref.id))
      .map((track) => ({ id: track.ref.id, title: track.title }));
  }

  async getTrack(trackId: string): Promise<TrackDetail> {
    return this.client.getTrack(trackId);
  }

  async createTrackDownloadLease(input: CreateDownloadLeaseInput): Promise<DownloadTrackLease> {
    const format =
      input.format === "m4a" ? "m4a" : input.format === "opus" ? "opus" : this.config.preferredFormat;
    const extraction = await this.extractor.extract(input.trackId, format);
    return {
      manifestUrl: extraction.streamUrl,
      requestHeaders: formatRequestHeaders(extraction.httpHeaders),
      formats: [extraction.format]
    };
  }
}
