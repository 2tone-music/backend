import type { SearchResult, TrackSummary } from "./types";

export interface CatalogService {
  search(query: string): Promise<SearchResult[]>;
  getTrack(id: string): Promise<TrackSummary | null>;
}
