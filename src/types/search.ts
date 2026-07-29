import type { AlbumSummary, ArtistSummary, TrackSummary } from "./media";

export type SearchSuggestion = {
  value: string;
  popularity?: number;
};

export type SearchHit =
  | { type: "artist"; item: ArtistSummary }
  | { type: "album"; item: AlbumSummary }
  | { type: "track"; item: TrackSummary };

export type SearchSuggestionsResult = {
  suggestions: SearchSuggestion[];
  directHits: SearchHit[];
};

export type SearchResultsResult = {
  topHits: SearchHit[];
  tracks: TrackSummary[];
  albums: AlbumSummary[];
  artists: ArtistSummary[];
};
