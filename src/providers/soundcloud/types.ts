export type SoundCloudUser = {
  avatar_url?: string | null;
  city?: string | null;
  country_code?: string | null;
  description?: string | null;
  followers_count?: number | null;
  id: number;
  kind?: "user";
  permalink_url?: string | null;
  playlist_count?: number | null;
  track_count?: number | null;
  username?: string | null;
  verified?: boolean;
};

export type SoundCloudTranscoding = {
  url?: string;
  preset?: string;
  duration?: number;
  snipped?: boolean;
  format?: {
    protocol?: string;
    mime_type?: string;
  };
  quality?: string;
  is_legacy_transcoding?: boolean;
};

export type SoundCloudTrack = {
  artwork_url?: string | null;
  created_at?: string | null;
  description?: string | null;
  reposts_count?: number | null;
  comment_count?: number | null;
  duration?: number | null;
  full_duration?: number | null;
  genre?: string | null;
  id: number;
  kind: "track";
  likes_count?: number | null;
  permalink_url?: string | null;
  playback_count?: number | null;
  publisher_metadata?: {
    artist?: string;
    album_title?: string;
    c_line_for_display?: string;
    explicit?: boolean;
    isrc?: string;
    p_line_for_display?: string;
    release_title?: string;
  } | null;
  release_date?: string | null;
  display_date?: string | null;
  streamable?: boolean;
  downloadable?: boolean | null;
  has_downloads_left?: boolean | null;
  tag_list?: string | null;
  title?: string | null;
  track_authorization?: string | null;
  media?: {
    transcodings?: SoundCloudTranscoding[];
  };
  user?: SoundCloudUser | null;
};

export type SoundCloudPlaylist = {
  artwork_url?: string | null;
  created_at?: string | null;
  description?: string | null;
  duration?: number | null;
  display_date?: string | null;
  genre?: string | null;
  id: number;
  is_album?: boolean;
  kind: "playlist";
  likes_count?: number | null;
  permalink_url?: string | null;
  reposts_count?: number | null;
  public?: boolean;
  release_date?: string | null;
  set_type?: string | null;
  title?: string | null;
  track_count?: number | null;
  tracks?: SoundCloudTrack[];
  user?: SoundCloudUser | null;
  user_id?: number | null;
};

export type SoundCloudPlaylistListResponse = {
  collection?: SoundCloudPlaylist[];
  next_href?: string | null;
};

export type SoundCloudTrackListResponse = {
  collection?: SoundCloudTrack[];
  next_href?: string | null;
  query_urn?: string | null;
};

export type SoundCloudUserListResponse = {
  collection?: SoundCloudUser[];
  next_href?: string | null;
  query_urn?: string | null;
};

export type SoundCloudLike = {
  created_at?: string | null;
  kind?: "like";
  track?: SoundCloudTrack | null;
};

export type SoundCloudLikesResponse = {
  collection?: SoundCloudLike[];
  next_href?: string | null;
  query_urn?: string | null;
};

export type SoundCloudStreamItem = {
  created_at?: string | null;
  type?: string;
  track?: SoundCloudTrack | null;
  user?: SoundCloudUser | null;
  uuid?: string | null;
};

export type SoundCloudStreamResponse = {
  collection?: SoundCloudStreamItem[];
  next_href?: string | null;
  query_urn?: string | null;
};

export type SoundCloudSearchItem = SoundCloudTrack | SoundCloudUser | SoundCloudPlaylist | {
  id: number;
  kind?: string;
};

export type SoundCloudSearchResponse = {
  collection?: SoundCloudSearchItem[];
  next_href?: string | null;
  total_results?: number;
};

export type SoundCloudSearchQuerySuggestion = {
  output?: string | null;
  query?: string | null;
};

export type SoundCloudSearchQueriesResponse = {
  collection?: SoundCloudSearchQuerySuggestion[];
  next_href?: string | null;
  query_urn?: string;
};

export type SoundCloudTracksResponse = SoundCloudTrack[];

export type SoundCloudRelatedTracksResponse = {
  collection?: SoundCloudTrack[];
  next_href?: string | null;
};

export type SoundCloudResolveResponse = SoundCloudTrack | SoundCloudUser | SoundCloudPlaylist | {
  id?: number;
  kind?: string;
};

export type SoundCloudTranscodingResponse = {
  url?: string;
};

export type SoundCloudTrackDownloadResponse = {
  redirectUri?: string;
};
