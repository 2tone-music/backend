import { bigint, bigserial, boolean, doublePrecision, index, integer, pgEnum, pgTable, serial, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";

export const userRole = pgEnum("user_role", ["user", "supporter", "verified", "admin"]);
export const userStatus = pgEnum("user_status", ["active", "disabled"]);
export const identityProvider = pgEnum("identity_provider", ["discord", "lastfm"]);
export const providerAccountStatus = pgEnum("provider_account_status", ["active", "disabled"]);

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: varchar("username", { length: 32 }).notNull(),
  display_name: varchar("display_name", { length: 80 }).notNull(),
  avatar_url: text("avatar_url"),
  password_hash: text("password_hash"),
  role: userRole("role").notNull().default("user"),
  status: userStatus("status").notNull().default("active"),
  playback_history_enabled: boolean("playback_history_enabled").notNull().default(false),
  scrobble_each_repeat: boolean("scrobble_each_repeat").notNull().default(false),
  tidal_quality: text("tidal_quality"),
  soundcloud_quality: text("soundcloud_quality"),
  youtube_quality: text("youtube_quality"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  last_login_at: timestamp("last_login_at", { withTimezone: true })
}, (table) => [
  uniqueIndex("ux_users_username").on(table.username),
  index("idx_users_role").on(table.role),
  index("idx_users_status").on(table.status)
]);

export const user_identities = pgTable("user_identities", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  provider: identityProvider("provider").notNull(),
  provider_user_id: text("provider_user_id").notNull(),
  provider_username: text("provider_username"),
  provider_avatar_url: text("provider_avatar_url"),
  access_token: text("access_token"),
  refresh_token: text("refresh_token"),
  token_expires_at: timestamp("token_expires_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  last_login_at: timestamp("last_login_at", { withTimezone: true })
}, (table) => [
  uniqueIndex("ux_user_identities_provider_user").on(table.provider, table.provider_user_id),
  uniqueIndex("ux_user_identities_user_provider").on(table.user_id, table.provider),
  index("idx_user_identities_user_id").on(table.user_id)
]);

export const sessions = pgTable("sessions", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  token_hash: text("token_hash").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  expires_at: timestamp("expires_at", { withTimezone: true }).notNull(),
  revoked_at: timestamp("revoked_at", { withTimezone: true }),
  last_seen_at: timestamp("last_seen_at", { withTimezone: true }),
  ip_address: text("ip_address"),
  user_agent: text("user_agent")
}, (table) => [
  uniqueIndex("ux_sessions_token_hash").on(table.token_hash),
  index("idx_sessions_user_id").on(table.user_id),
  index("idx_sessions_expires_at").on(table.expires_at)
]);

export const user_totp = pgTable("user_totp", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  secret: text("secret").notNull(),
  confirmed_at: timestamp("confirmed_at", { withTimezone: true }),
  last_used_step: bigint("last_used_step", { mode: "number" }),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  uniqueIndex("ux_user_totp_user_id").on(table.user_id)
]);

export const totp_recovery_codes = pgTable("totp_recovery_codes", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  code_hash: text("code_hash").notNull(),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  used_at: timestamp("used_at", { withTimezone: true })
}, (table) => [
  uniqueIndex("ux_totp_recovery_codes_user_hash").on(table.user_id, table.code_hash),
  index("idx_totp_recovery_codes_user_id").on(table.user_id)
]);

export const ban_targets = pgTable("ban_targets", {
  id: serial("id").primaryKey(),
  target_type: text("target_type").notNull(),
  target_value: text("target_value").notNull(),
  reason: text("reason"),
  banned_by_user_id: integer("banned_by_user_id").references(() => users.id, { onDelete: "set null" }),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  revoked_at: timestamp("revoked_at", { withTimezone: true })
}, (table) => [
  uniqueIndex("ux_ban_targets_type_value").on(table.target_type, table.target_value),
  index("idx_ban_targets_active").on(table.target_type, table.target_value, table.revoked_at),
  index("idx_ban_targets_banned_by").on(table.banned_by_user_id)
]);

export const flagged_ips = pgTable("flagged_ips", {
  id: serial("id").primaryKey(),
  ip_address: text("ip_address").notNull(),
  reason: text("reason"),
  hit_count: integer("hit_count").notNull().default(1),
  first_seen_at: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  last_seen_at: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  uniqueIndex("ux_flagged_ips_ip").on(table.ip_address)
]);

export const provider_accounts = pgTable("provider_accounts", {
  id: serial("id").primaryKey(),
  provider: text("provider").notNull(),
  account_label: text("account_label").notNull(),
  owner_user_id: integer("owner_user_id").references(() => users.id, { onDelete: "set null" }),
  proxy_url: text("proxy_url"),
  status: providerAccountStatus("status").notNull().default("active"),
  is_default: boolean("is_default").notNull().default(false),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  index("idx_provider_accounts_owner_user_id").on(table.owner_user_id),
  index("idx_provider_accounts_provider_status").on(table.provider, table.status)
]);

export const provider_tokens = pgTable("provider_tokens", {
  id: serial("id").primaryKey(),
  provider_account_id: integer("provider_account_id").notNull().references(() => provider_accounts.id, { onDelete: "cascade" }),
  client_id: text("client_id").notNull(),
  client_secret: text("client_secret").notNull(),
  access_token: text("access_token").notNull(),
  refresh_token: text("refresh_token"),
  token_type: text("token_type"),
  scope: text("scope"),
  expires_at: timestamp("expires_at", { withTimezone: true }),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  uniqueIndex("ux_provider_tokens_provider_account_id").on(table.provider_account_id)
]);

export const playlists = pgTable("playlists", {
  id: serial("id").primaryKey(),
  owner_user_id: integer("owner_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: varchar("name", { length: 160 }).notNull(),
  description: text("description"),
  cover_key: text("cover_key"),
  cover_url: text("cover_url"),
  cover_width: integer("cover_width"),
  cover_height: integer("cover_height"),
  cover_version: integer("cover_version"),
  is_public: boolean("is_public").notNull().default(false),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updated_at: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  index("idx_playlists_owner_user_id").on(table.owner_user_id),
  index("idx_playlists_public").on(table.is_public)
]);

export const playlist_tracks = pgTable("playlist_tracks", {
  id: serial("id").primaryKey(),
  playlist_id: integer("playlist_id").notNull().references(() => playlists.id, { onDelete: "cascade" }),
  track_id: bigint("track_id", { mode: "number" }).references(() => media_tracks.id, { onDelete: "restrict" }),
  position: integer("position").notNull(),
  provider: text("provider").notNull(),
  provider_track_id: text("provider_track_id").notNull(),
  provider_url: text("provider_url"),
  track_title: text("track_title").notNull(),
  track_duration_ms: integer("track_duration_ms"),
  track_explicit: boolean("track_explicit"),
  track_image_url: text("track_image_url"),
  track_image_artwork_id: text("track_image_artwork_id"),
  track_image_width: integer("track_image_width"),
  track_image_height: integer("track_image_height"),
  track_popularity: doublePrecision("track_popularity"),
  track_stat_plays: integer("track_stat_plays"),
  track_stat_likes: integer("track_stat_likes"),
  track_stat_reposts: integer("track_stat_reposts"),
  track_stat_comments: integer("track_stat_comments"),
  track_version: text("track_version"),
  track_description: text("track_description"),
  track_release_date: text("track_release_date"),
  track_genre: text("track_genre"),
  track_isrc: text("track_isrc"),
  track_copyright: text("track_copyright"),
  track_bpm: doublePrecision("track_bpm"),
  track_key: text("track_key"),
  track_key_scale: text("track_key_scale"),
  track_access_type: text("track_access_type"),
  track_availability: text("track_availability").array(),
  track_media_tags: text("track_media_tags").array(),
  track_external_links: text("track_external_links").array(),
  track_created_at: text("track_created_at"),
  album_provider: text("album_provider"),
  album_id: text("album_id"),
  album_url: text("album_url"),
  album_title: text("album_title"),
  album_image_url: text("album_image_url"),
  album_image_artwork_id: text("album_image_artwork_id"),
  album_image_width: integer("album_image_width"),
  album_image_height: integer("album_image_height"),
  album_type: text("album_type"),
  album_release_date: text("album_release_date"),
  album_duration_ms: integer("album_duration_ms"),
  album_number_of_items: integer("album_number_of_items"),
  album_copyright: text("album_copyright"),
  added_by_user_id: integer("added_by_user_id").references(() => users.id, { onDelete: "set null" }),
  added_at: timestamp("added_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  uniqueIndex("ux_playlist_tracks_playlist_position").on(table.playlist_id, table.position),
  index("idx_playlist_tracks_provider_track").on(table.provider, table.provider_track_id),
  index("idx_playlist_tracks_playlist_id").on(table.playlist_id),
  index("idx_playlist_tracks_track_id").on(table.track_id)
]);

export const playlist_track_artists = pgTable("playlist_track_artists", {
  id: serial("id").primaryKey(),
  playlist_track_id: integer("playlist_track_id").notNull().references(() => playlist_tracks.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  provider: text("provider").notNull(),
  provider_artist_id: text("provider_artist_id").notNull(),
  provider_url: text("provider_url"),
  name: text("name").notNull(),
  image_url: text("image_url"),
  image_artwork_id: text("image_artwork_id"),
  image_width: integer("image_width"),
  image_height: integer("image_height"),
  handle: text("handle"),
  popularity: doublePrecision("popularity"),
  stat_followers: integer("stat_followers"),
  spotlighted: boolean("spotlighted")
}, (table) => [
  uniqueIndex("ux_playlist_track_artists_position").on(table.playlist_track_id, table.position),
  index("idx_playlist_track_artists_artist").on(table.provider, table.provider_artist_id)
]);

export const liked_tracks = pgTable("liked_tracks", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  track_id: bigint("track_id", { mode: "number" }).references(() => media_tracks.id, { onDelete: "restrict" }),
  provider: text("provider").notNull(),
  provider_track_id: text("provider_track_id").notNull(),
  provider_url: text("provider_url"),
  track_title: text("track_title").notNull(),
  track_duration_ms: integer("track_duration_ms"),
  track_explicit: boolean("track_explicit"),
  track_image_url: text("track_image_url"),
  track_image_artwork_id: text("track_image_artwork_id"),
  track_image_width: integer("track_image_width"),
  track_image_height: integer("track_image_height"),
  track_popularity: doublePrecision("track_popularity"),
  track_stat_plays: integer("track_stat_plays"),
  track_stat_likes: integer("track_stat_likes"),
  track_stat_reposts: integer("track_stat_reposts"),
  track_stat_comments: integer("track_stat_comments"),
  track_version: text("track_version"),
  track_description: text("track_description"),
  track_release_date: text("track_release_date"),
  track_genre: text("track_genre"),
  track_isrc: text("track_isrc"),
  track_copyright: text("track_copyright"),
  track_bpm: doublePrecision("track_bpm"),
  track_key: text("track_key"),
  track_key_scale: text("track_key_scale"),
  track_access_type: text("track_access_type"),
  track_availability: text("track_availability").array(),
  track_media_tags: text("track_media_tags").array(),
  track_external_links: text("track_external_links").array(),
  track_created_at: text("track_created_at"),
  album_provider: text("album_provider"),
  album_id: text("album_id"),
  album_url: text("album_url"),
  album_title: text("album_title"),
  album_image_url: text("album_image_url"),
  album_image_artwork_id: text("album_image_artwork_id"),
  album_image_width: integer("album_image_width"),
  album_image_height: integer("album_image_height"),
  album_type: text("album_type"),
  album_release_date: text("album_release_date"),
  album_duration_ms: integer("album_duration_ms"),
  album_number_of_items: integer("album_number_of_items"),
  album_copyright: text("album_copyright"),
  created_at: timestamp("created_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  uniqueIndex("ux_liked_tracks_user_provider_track").on(table.user_id, table.provider, table.provider_track_id),
  index("idx_liked_tracks_user_created").on(table.user_id, table.created_at),
  index("idx_liked_tracks_provider_track").on(table.provider, table.provider_track_id),
  index("idx_liked_tracks_track_id").on(table.track_id)
]);

export const liked_track_artists = pgTable("liked_track_artists", {
  id: serial("id").primaryKey(),
  liked_track_id: integer("liked_track_id").notNull().references(() => liked_tracks.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  provider: text("provider").notNull(),
  provider_artist_id: text("provider_artist_id").notNull(),
  provider_url: text("provider_url"),
  name: text("name").notNull(),
  image_url: text("image_url"),
  image_artwork_id: text("image_artwork_id"),
  image_width: integer("image_width"),
  image_height: integer("image_height"),
  handle: text("handle"),
  popularity: doublePrecision("popularity"),
  stat_followers: integer("stat_followers"),
  spotlighted: boolean("spotlighted")
}, (table) => [
  uniqueIndex("ux_liked_track_artists_position").on(table.liked_track_id, table.position),
  index("idx_liked_track_artists_artist").on(table.provider, table.provider_artist_id)
]);

export const playback_history = pgTable("playback_history", {
  id: serial("id").primaryKey(),
  user_id: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  track_id: bigint("track_id", { mode: "number" }).references(() => media_tracks.id, { onDelete: "restrict" }),
  playback_session_id: varchar("playback_session_id", { length: 80 }).notNull(),
  provider: text("provider").notNull(),
  provider_track_id: text("provider_track_id").notNull(),
  provider_url: text("provider_url"),
  track_title: text("track_title").notNull(),
  track_duration_ms: integer("track_duration_ms"),
  track_explicit: boolean("track_explicit"),
  track_image_url: text("track_image_url"),
  track_image_artwork_id: text("track_image_artwork_id"),
  track_image_width: integer("track_image_width"),
  track_image_height: integer("track_image_height"),
  track_popularity: doublePrecision("track_popularity"),
  track_stat_plays: integer("track_stat_plays"),
  track_stat_likes: integer("track_stat_likes"),
  track_stat_reposts: integer("track_stat_reposts"),
  track_stat_comments: integer("track_stat_comments"),
  track_version: text("track_version"),
  track_description: text("track_description"),
  track_release_date: text("track_release_date"),
  track_genre: text("track_genre"),
  track_isrc: text("track_isrc"),
  track_copyright: text("track_copyright"),
  track_bpm: doublePrecision("track_bpm"),
  track_key: text("track_key"),
  track_key_scale: text("track_key_scale"),
  track_access_type: text("track_access_type"),
  track_availability: text("track_availability").array(),
  track_media_tags: text("track_media_tags").array(),
  track_external_links: text("track_external_links").array(),
  track_created_at: text("track_created_at"),
  album_provider: text("album_provider"),
  album_id: text("album_id"),
  album_url: text("album_url"),
  album_title: text("album_title"),
  album_image_url: text("album_image_url"),
  album_image_artwork_id: text("album_image_artwork_id"),
  album_image_width: integer("album_image_width"),
  album_image_height: integer("album_image_height"),
  album_type: text("album_type"),
  album_release_date: text("album_release_date"),
  album_duration_ms: integer("album_duration_ms"),
  album_number_of_items: integer("album_number_of_items"),
  album_copyright: text("album_copyright"),
  started_at: timestamp("started_at", { withTimezone: true }).notNull(),
  completed_at: timestamp("completed_at", { withTimezone: true }),
  listened_ms: integer("listened_ms").notNull(),
  duration_ms: integer("duration_ms").notNull(),
  counted_as_play: boolean("counted_as_play").notNull().default(false),
  source: text("source")
}, (table) => [
  uniqueIndex("ux_playback_history_user_session").on(table.user_id, table.playback_session_id),
  index("idx_playback_history_user_started").on(table.user_id, table.started_at),
  index("idx_playback_history_user_track").on(table.user_id, table.provider, table.provider_track_id),
  index("idx_playback_history_track_started").on(table.provider, table.provider_track_id, table.started_at),
  index("idx_playback_history_counted").on(table.user_id, table.counted_as_play, table.started_at),
  index("idx_playback_history_track_id_started").on(table.track_id, table.started_at)
]);

export const playback_history_artists = pgTable("playback_history_artists", {
  id: serial("id").primaryKey(),
  playback_history_id: integer("playback_history_id").notNull().references(() => playback_history.id, { onDelete: "cascade" }),
  position: integer("position").notNull(),
  provider: text("provider").notNull(),
  provider_artist_id: text("provider_artist_id").notNull(),
  provider_url: text("provider_url"),
  name: text("name").notNull(),
  image_url: text("image_url"),
  image_artwork_id: text("image_artwork_id"),
  image_width: integer("image_width"),
  image_height: integer("image_height"),
  handle: text("handle"),
  popularity: doublePrecision("popularity"),
  stat_followers: integer("stat_followers"),
  spotlighted: boolean("spotlighted")
}, (table) => [
  uniqueIndex("ux_playback_history_artists_position").on(table.playback_history_id, table.position),
  index("idx_playback_history_artists_artist").on(table.provider, table.provider_artist_id)
]);

export const media_albums = pgTable("media_albums", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  provider: text("provider").notNull(),
  provider_album_id: text("provider_album_id").notNull(),
  provider_url: text("provider_url"),
  title: text("title").notNull(),
  image_url: text("image_url"),
  image_artwork_id: text("image_artwork_id"),
  image_width: integer("image_width"),
  image_height: integer("image_height"),
  album_type: text("album_type"),
  release_date: text("release_date"),
  duration_ms: integer("duration_ms"),
  number_of_items: integer("number_of_items"),
  copyright: text("copyright"),
  metadata_source: text("metadata_source").notNull().default("durable_action"),
  metadata_updated_at: timestamp("metadata_updated_at", { withTimezone: true }).notNull().defaultNow(),
  first_seen_at: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  last_seen_at: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  uniqueIndex("ux_media_albums_provider_album").on(table.provider, table.provider_album_id)
]);

export const media_tracks = pgTable("media_tracks", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  provider: text("provider").notNull(),
  provider_track_id: text("provider_track_id").notNull(),
  provider_url: text("provider_url"),
  title: text("title").notNull(),
  duration_ms: integer("duration_ms"),
  explicit: boolean("explicit"),
  image_url: text("image_url"),
  image_artwork_id: text("image_artwork_id"),
  image_width: integer("image_width"),
  image_height: integer("image_height"),
  popularity: doublePrecision("popularity"),
  stat_plays: integer("stat_plays"),
  stat_likes: integer("stat_likes"),
  stat_reposts: integer("stat_reposts"),
  stat_comments: integer("stat_comments"),
  version: text("version"),
  description: text("description"),
  release_date: text("release_date"),
  genre: text("genre"),
  isrc: text("isrc"),
  copyright: text("copyright"),
  bpm: doublePrecision("bpm"),
  musical_key: text("musical_key"),
  key_scale: text("key_scale"),
  access_type: text("access_type"),
  availability: text("availability").array(),
  media_tags: text("media_tags").array(),
  external_links: text("external_links").array(),
  provider_created_at: text("provider_created_at"),
  album_id: bigint("album_id", { mode: "number" }).references(() => media_albums.id, { onDelete: "set null" }),
  metadata_source: text("metadata_source").notNull().default("durable_action"),
  metadata_updated_at: timestamp("metadata_updated_at", { withTimezone: true }).notNull().defaultNow(),
  first_seen_at: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  last_seen_at: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  uniqueIndex("ux_media_tracks_provider_track").on(table.provider, table.provider_track_id),
  index("idx_media_tracks_album_id").on(table.album_id)
]);

export const media_artists = pgTable("media_artists", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  provider: text("provider").notNull(),
  provider_artist_id: text("provider_artist_id").notNull(),
  provider_url: text("provider_url"),
  name: text("name").notNull(),
  image_url: text("image_url"),
  image_artwork_id: text("image_artwork_id"),
  image_width: integer("image_width"),
  image_height: integer("image_height"),
  handle: text("handle"),
  popularity: doublePrecision("popularity"),
  stat_followers: integer("stat_followers"),
  spotlighted: boolean("spotlighted"),
  metadata_source: text("metadata_source").notNull().default("durable_action"),
  metadata_updated_at: timestamp("metadata_updated_at", { withTimezone: true }).notNull().defaultNow(),
  first_seen_at: timestamp("first_seen_at", { withTimezone: true }).notNull().defaultNow(),
  last_seen_at: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow()
}, (table) => [
  uniqueIndex("ux_media_artists_provider_artist").on(table.provider, table.provider_artist_id)
]);

export const media_track_artists = pgTable("media_track_artists", {
  track_id: bigint("track_id", { mode: "number" }).notNull().references(() => media_tracks.id, { onDelete: "cascade" }),
  artist_id: bigint("artist_id", { mode: "number" }).notNull().references(() => media_artists.id, { onDelete: "cascade" }),
  position: integer("position").notNull()
}, (table) => [
  uniqueIndex("ux_media_track_artists_position").on(table.track_id, table.position),
  index("idx_media_track_artists_artist").on(table.artist_id)
]);
