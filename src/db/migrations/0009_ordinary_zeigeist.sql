CREATE TABLE "media_albums" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"provider_album_id" text NOT NULL,
	"provider_url" text,
	"title" text NOT NULL,
	"image_url" text,
	"image_artwork_id" text,
	"image_width" integer,
	"image_height" integer,
	"album_type" text,
	"release_date" text,
	"duration_ms" integer,
	"number_of_items" integer,
	"copyright" text,
	"metadata_source" text DEFAULT 'durable_action' NOT NULL,
	"metadata_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_artists" (
	"id" bigserial PRIMARY KEY NOT NULL,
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
	"spotlighted" boolean,
	"metadata_source" text DEFAULT 'durable_action' NOT NULL,
	"metadata_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_track_artists" (
	"track_id" bigint NOT NULL,
	"artist_id" bigint NOT NULL,
	"position" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "media_tracks" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"provider_track_id" text NOT NULL,
	"provider_url" text,
	"title" text NOT NULL,
	"duration_ms" integer,
	"explicit" boolean,
	"image_url" text,
	"image_artwork_id" text,
	"image_width" integer,
	"image_height" integer,
	"popularity" double precision,
	"stat_plays" integer,
	"stat_likes" integer,
	"stat_reposts" integer,
	"stat_comments" integer,
	"version" text,
	"description" text,
	"release_date" text,
	"genre" text,
	"isrc" text,
	"copyright" text,
	"bpm" double precision,
	"musical_key" text,
	"key_scale" text,
	"access_type" text,
	"availability" text[],
	"media_tags" text[],
	"external_links" text[],
	"provider_created_at" text,
	"album_id" bigint,
	"metadata_source" text DEFAULT 'durable_action' NOT NULL,
	"metadata_updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "liked_tracks" ADD COLUMN "track_id" bigint;--> statement-breakpoint
ALTER TABLE "playback_history" ADD COLUMN "track_id" bigint;--> statement-breakpoint
ALTER TABLE "playlist_tracks" ADD COLUMN "track_id" bigint;--> statement-breakpoint
ALTER TABLE "media_track_artists" ADD CONSTRAINT "media_track_artists_track_id_media_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."media_tracks"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_track_artists" ADD CONSTRAINT "media_track_artists_artist_id_media_artists_id_fk" FOREIGN KEY ("artist_id") REFERENCES "public"."media_artists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_tracks" ADD CONSTRAINT "media_tracks_album_id_media_albums_id_fk" FOREIGN KEY ("album_id") REFERENCES "public"."media_albums"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ux_media_albums_provider_album" ON "media_albums" USING btree ("provider","provider_album_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_media_artists_provider_artist" ON "media_artists" USING btree ("provider","provider_artist_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_media_track_artists_position" ON "media_track_artists" USING btree ("track_id","position");--> statement-breakpoint
CREATE INDEX "idx_media_track_artists_artist" ON "media_track_artists" USING btree ("artist_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ux_media_tracks_provider_track" ON "media_tracks" USING btree ("provider","provider_track_id");--> statement-breakpoint
CREATE INDEX "idx_media_tracks_album_id" ON "media_tracks" USING btree ("album_id");