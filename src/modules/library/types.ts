import type { ProviderName } from "../../providers";
import type { TrackSummary } from "../../types/media";

export type LikedTrackItem = {
  provider: ProviderName;
  trackId: string;
  track: TrackSummary;
  likedAt: string;
};

export type LikedTracksPage = {
  data: LikedTrackItem[];
  page?: {
    nextCursor?: string;
  };
};

export type TrackLikeResponse = LikedTrackItem & {
  liked: true;
};

export type TrackLikeState = {
  liked: boolean;
  provider: ProviderName;
  trackId: string;
};

export type TrackLikeRef = {
  provider: ProviderName;
  id: string;
};
