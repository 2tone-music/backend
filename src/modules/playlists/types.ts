import type { ProviderName } from "../../providers";
import type { TrackSummary } from "../../types/media";

export type Playlist = {
  id: string;
  ownerUserId: number;
  name: string;
  description: string | null;
  cover: PlaylistCover | null;
  isPublic: boolean;
  trackCount: number;
  createdAt: string;
  updatedAt: string;
};

export type PlaylistCover = {
  key: string;
  url: string;
  width: number | null;
  height: number | null;
  version: number;
};

export type PlaylistCoverInput = {
  key: string;
  url: string;
  width: number;
  height: number;
  version: number;
};

export type PlaylistItem = {
  id: string;
  playlistId: string;
  position: number;
  addedAt: string;
  addedByUserId: number | null;
  provider: ProviderName;
  providerTrackId: string;
  providerUrl?: string;
  track: TrackSummary;
};

export type PlaylistDetail = Playlist & {
  tracks: PlaylistItem[];
};

export type CreatePlaylistInput = {
  name: string;
  description?: string;
  isPublic?: boolean;
};

export type UpdatePlaylistInput = {
  name?: string;
  description?: string | null;
  isPublic?: boolean;
};

export type AddPlaylistTrackInput = {
  track: TrackSummary;
  position?: number;
};

export type ReorderPlaylistTrackInput = {
  itemId: string;
  position: number;
};

export type BulkAddTrackRef = {
  ref: {
    provider: ProviderName;
    id: string;
    url?: string;
  };
};

export type BulkAddSource =
  | { type: "album"; provider: ProviderName; id: string }
  | { type: "playlist"; id: string };

export type BulkAddPlaylistTracksInput = {
  tracks?: BulkAddTrackRef[];
  source?: BulkAddSource;
  onDuplicate?: "skip" | "add";
};
