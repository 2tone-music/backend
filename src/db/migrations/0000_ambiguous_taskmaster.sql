CREATE TYPE "public"."identity_provider" AS ENUM('discord');--> statement-breakpoint
CREATE TYPE "public"."provider_account_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('user', 'supporter', 'verified', 'admin');--> statement-breakpoint
CREATE TYPE "public"."user_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "playback_history" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"playback_session_id" varchar(80) NOT NULL,
	"provider" text NOT NULL,
	"provider_track_id" text NOT NULL,
	"provider_url" text,
	"track_title" text NOT NULL,
	"track_duration_ms" integer,
	"track_explicit" boolean,
	"track_image_url" text,
	"track_image_artwork_id" text,
	"track_image_width" integer,
	"track_image_height" integer,
	"track_popularity" double precision,
	"track_stat_plays" integer,
	"track_stat_likes" integer,
	"track_stat_reposts" integer,
	"track_stat_comments" integer,
	"track_version" text,
	"track_description" text,
	"track_release_date" text,
	"track_genre" text,
	"track_isrc" text,
	"track_copyright" text,
	"track_bpm" double precision,
	"track_key" text,
	"track_key_scale" text,
	"track_access_type" text,
	"track_availability" text[],
	"track_media_tags" text[],
	"track_external_links" text[],
	"track_created_at" text,
	"album_provider" text,
	"album_id" text,
	"album_url" text,
	"album_title" text,
	"album_image_url" text,
	"album_image_artwork_id" text,
	"album_image_width" integer,
	"album_image_height" integer,
	"album_type" text,
	"album_release_date" text,
	"album_duration_ms" integer,
	"album_number_of_items" integer,
	"album_copyright" text,
	"started_at" timestamp with time zone NOT NULL,
	"completed_at" timestamp with time zone,
	"listened_ms" integer NOT NULL,
	"duration_ms" integer NOT NULL,
	"counted_as_play" boolean DEFAULT false NOT NULL,
	"source" text
);
--> statement-breakpoint
CREATE TABLE "playback_history_artists" (
	"id" serial PRIMARY KEY NOT NULL,
	"playback_history_id" integer NOT NULL,
	"position" integer NOT NULL,
	"provider" text NOT NULL,
	"provider_artist_id" text NOT NULL,
	"provider_url" text,
	"name" text NOT NULL,
	"image_url" text,
	"image_artwork_id" text,
	"image_width" integer,
	"image_height" integer,
	"handle" text,
	"popularity" double precision,
	"stat_followers" integer,
	"spotlighted" boolean
);
--> statement-breakpoint
CREATE TABLE "playlist_tracks" (
	"id" serial PRIMARY KEY NOT NULL,
	"playlist_id" integer NOT NULL,
	"position" integer NOT NULL,
	"provider" text NOT NULL,
	"provider_track_id" text NOT NULL,
	"provider_url" text,
	"track_title" text NOT NULL,
	"track_duration_ms" integer,
	"track_explicit" boolean,
	"track_image_url" text,
	"track_image_artwork_id" text,
	"track_image_width" integer,
	"track_image_height" integer,
	"track_popularity" double precision,
	"track_stat_plays" integer,
	"track_stat_likes" integer,
	"track_stat_reposts" integer,
	"track_stat_comments" integer,
	"track_version" text,
	"track_description" text,
	"track_release_date" text,
	"track_genre" text,
	"track_isrc" text,
	"track_copyright" text,
	"track_bpm" double precision,
	"track_key" text,
	"track_key_scale" text,
	"track_access_type" text,
	"track_availability" text[],
	"track_media_tags" text[],
	"track_external_links" text[],
	"track_created_at" text,
	"album_provider" text,
	"album_id" text,
	"album_url" text,
	"album_title" text,
	"album_image_url" text,
	"album_image_artwork_id" text,
	"album_image_width" integer,
	"album_image_height" integer,
	"album_type" text,
	"album_release_date" text,
	"album_duration_ms" integer,
	"album_number_of_items" integer,
	"album_copyright" text,
	"added_by_user_id" integer,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "playlist_track_artists" (
	"id" serial PRIMARY KEY NOT NULL,
	"playlist_track_id" integer NOT NULL,
	"position" integer NOT NULL,
	"provider" text NOT NULL,
	"provider_artist_id" text NOT NULL,
	"provider_url" text,
	"name" text NOT NULL,
	"image_url" text,
	"image_artwork_id" text,
	"image_width" integer,
	"image_height" integer,
	"handle" text,
	"popularity" double precision,
	"stat_followers" integer,
	"spotlighted" boolean
);
--> statement-breakpoint
CREATE TABLE "playlists" (
	"id" serial PRIMARY KEY NOT NULL,
	"owner_user_id" integer NOT NULL,
	"name" varchar(160) NOT NULL,
	"description" text,
	"is_public" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_accounts" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"account_label" text NOT NULL,
	"owner_user_id" integer,
	"proxy_url" text,
	"status" "provider_account_status" DEFAULT 'active' NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_tokens" (
	"id" serial PRIMARY KEY NOT NULL,
	"provider_account_id" integer NOT NULL,
	"client_id" text NOT NULL,
	"client_secret" text NOT NULL,
	"access_token" text NOT NULL,
	"refresh_token" text,
	"token_type" text,
	"scope" text,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"ip_address" text,
	"user_agent" text
);
--> statement-breakpoint
CREATE TABLE "user_identities" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
	"provider" "identity_provider" NOT NULL,
	"provider_user_id" text NOT NULL,
	"provider_username" text,
	"provider_avatar_url" text,
	"access_token" text,
	"refresh_token" text,
	"token_expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" serial PRIMARY KEY NOT NULL,
	"username" varchar(32) NOT NULL,
	"display_name" varchar(80) NOT NULL,
	"avatar_url" text,
	"password_hash" text,
	"role" "user_role" DEFAULT 'user' NOT NULL,
	"status" "user_status" DEFAULT 'active' NOT NULL,
	"playback_history_enabled" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "playback_history" ADD CONSTRAINT "playback_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playback_history_artists" ADD CONSTRAINT "playback_history_artists_playback_history_id_playback_history_id_fk" FOREIGN KEY ("playback_history_id") REFERENCES "public"."playback_history"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlist_tracks" ADD CONSTRAINT "playlist_tracks_playlist_id_playlists_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."playlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlist_tracks" ADD CONSTRAINT "playlist_tracks_added_by_user_id_users_id_fk" FOREIGN KEY ("added_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlist_track_artists" ADD CONSTRAINT "playlist_track_artists_playlist_track_id_playlist_tracks_id_fk" FOREIGN KEY ("playlist_track_id") REFERENCES "public"."playlist_tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlists" ADD CONSTRAINT "playlists_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_accounts" ADD CONSTRAINT "provider_accounts_owner_user_id_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "provider_tokens" ADD CONSTRAINT "provider_tokens_provider_account_id_provider_accounts_id_fk" FOREIGN KEY ("provider_account_id") REFERENCES "public"."provider_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_identities" ADD CONSTRAINT "user_identities_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_playback_history_user_session" ON "playback_history" USING btree ("user_id","playback_session_id");--> statement-breakpoint
CREATE INDEX "idx_playback_history_user_started" ON "playback_history" USING btree ("user_id","started_at");--> statement-breakpoint
CREATE INDEX "idx_playback_history_user_track" ON "playback_history" USING btree ("user_id","provider","provider_track_id");--> statement-breakpoint
CREATE INDEX "idx_playback_history_track_started" ON "playback_history" USING btree ("provider","provider_track_id","started_at");--> statement-breakpoint
CREATE INDEX "idx_playback_history_counted" ON "playback_history" USING btree ("user_id","counted_as_play","started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_playback_history_artists_position" ON "playback_history_artists" USING btree ("playback_history_id","position");--> statement-breakpoint
CREATE INDEX "idx_playback_history_artists_artist" ON "playback_history_artists" USING btree ("provider","provider_artist_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_playlist_tracks_playlist_position" ON "playlist_tracks" USING btree ("playlist_id","position");--> statement-breakpoint
CREATE INDEX "idx_playlist_tracks_provider_track" ON "playlist_tracks" USING btree ("provider","provider_track_id");--> statement-breakpoint
CREATE INDEX "idx_playlist_tracks_playlist_id" ON "playlist_tracks" USING btree ("playlist_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_playlist_track_artists_position" ON "playlist_track_artists" USING btree ("playlist_track_id","position");--> statement-breakpoint
CREATE INDEX "idx_playlist_track_artists_artist" ON "playlist_track_artists" USING btree ("provider","provider_artist_id");--> statement-breakpoint
CREATE INDEX "idx_playlists_owner_user_id" ON "playlists" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "idx_playlists_public" ON "playlists" USING btree ("is_public");--> statement-breakpoint
CREATE INDEX "idx_provider_accounts_owner_user_id" ON "provider_accounts" USING btree ("owner_user_id");--> statement-breakpoint
CREATE INDEX "idx_provider_accounts_provider_status" ON "provider_accounts" USING btree ("provider","status");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_provider_tokens_provider_account_id" ON "provider_tokens" USING btree ("provider_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_sessions_token_hash" ON "sessions" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "idx_sessions_user_id" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "idx_sessions_expires_at" ON "sessions" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_identities_provider_user" ON "user_identities" USING btree ("provider","provider_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_user_identities_user_provider" ON "user_identities" USING btree ("user_id","provider");--> statement-breakpoint
CREATE INDEX "idx_user_identities_user_id" ON "user_identities" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_users_username" ON "users" USING btree ("username");--> statement-breakpoint
CREATE INDEX "idx_users_role" ON "users" USING btree ("role");--> statement-breakpoint
CREATE INDEX "idx_users_status" ON "users" USING btree ("status");
