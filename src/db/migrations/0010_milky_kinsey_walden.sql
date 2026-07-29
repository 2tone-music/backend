ALTER TABLE "liked_tracks" ADD CONSTRAINT "liked_tracks_track_id_media_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."media_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playback_history" ADD CONSTRAINT "playback_history_track_id_media_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."media_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "playlist_tracks" ADD CONSTRAINT "playlist_tracks_track_id_media_tracks_id_fk" FOREIGN KEY ("track_id") REFERENCES "public"."media_tracks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_liked_tracks_track_id" ON "liked_tracks" USING btree ("track_id");--> statement-breakpoint
CREATE INDEX "idx_playback_history_track_id_started" ON "playback_history" USING btree ("track_id","started_at");--> statement-breakpoint
CREATE INDEX "idx_playlist_tracks_track_id" ON "playlist_tracks" USING btree ("track_id");