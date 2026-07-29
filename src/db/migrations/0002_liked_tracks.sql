CREATE TABLE "liked_tracks" (
	"id" serial PRIMARY KEY NOT NULL,
	"user_id" integer NOT NULL,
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
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "liked_track_artists" (
	"id" serial PRIMARY KEY NOT NULL,
	"liked_track_id" integer NOT NULL,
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
ALTER TABLE "liked_tracks" ADD CONSTRAINT "liked_tracks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "liked_track_artists" ADD CONSTRAINT "liked_track_artists_liked_track_id_liked_tracks_id_fk" FOREIGN KEY ("liked_track_id") REFERENCES "public"."liked_tracks"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_liked_tracks_user_provider_track" ON "liked_tracks" USING btree ("user_id","provider","provider_track_id");
--> statement-breakpoint
CREATE INDEX "idx_liked_tracks_user_created" ON "liked_tracks" USING btree ("user_id","created_at");
--> statement-breakpoint
CREATE INDEX "idx_liked_tracks_provider_track" ON "liked_tracks" USING btree ("provider","provider_track_id");
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_liked_track_artists_position" ON "liked_track_artists" USING btree ("liked_track_id","position");
--> statement-breakpoint
CREATE INDEX "idx_liked_track_artists_artist" ON "liked_track_artists" USING btree ("provider","provider_artist_id");
