CREATE TABLE "ban_targets" (
	"id" serial PRIMARY KEY NOT NULL,
	"target_type" text NOT NULL,
	"target_value" text NOT NULL,
	"reason" text,
	"banned_by_user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "ban_targets_target_type_check" CHECK ("target_type" IN ('discord_id', 'username', 'ip'))
);
--> statement-breakpoint
ALTER TABLE "ban_targets" ADD CONSTRAINT "ban_targets_banned_by_user_id_users_id_fk" FOREIGN KEY ("banned_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "ux_ban_targets_type_value" ON "ban_targets" USING btree ("target_type","target_value");
--> statement-breakpoint
CREATE INDEX "idx_ban_targets_active" ON "ban_targets" USING btree ("target_type","target_value","revoked_at");
--> statement-breakpoint
CREATE INDEX "idx_ban_targets_banned_by" ON "ban_targets" USING btree ("banned_by_user_id");
