import type { ProviderName } from "../../providers";
import type { TrackDetail } from "../../types/media";

export type DownloadQuality = "LOW" | "HIGH" | "LOSSLESS" | "HIRES";

export type ParsedDownloadSource =
  | { kind: "track"; id: string }
  | { kind: "album"; id: string };

export type DownloadAlbumTrack = {
  id: string;
  title: string;
};

export type DownloadTrackLease = {
  manifestUrl: string;
  requestHeaders?: string;
  trackPresentation?: string;
  previewReason?: string;
  formats?: string[];
};

export type CreateDownloadLeaseInput = {
  userId: number;
  clientIp: string;
  trackId: string;
  quality: DownloadQuality;
  allowOriginalDownload?: boolean;

  format?: string;
};

export interface DownloadProviderAdapter {
  readonly provider: ProviderName;
  parseSource(input: string): ParsedDownloadSource | null;
  getAlbumTracks(albumId: string): Promise<DownloadAlbumTrack[]>;
  getTrack(trackId: string): Promise<TrackDetail>;
  createTrackDownloadLease(input: CreateDownloadLeaseInput): Promise<DownloadTrackLease>;
  prepareTrackDownloadLease?(input: CreateDownloadLeaseInput): Promise<DownloadTrackLease>;
}
