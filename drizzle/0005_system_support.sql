ALTER TABLE "systems" ADD COLUMN "support_kind" text;--> statement-breakpoint
ALTER TABLE "systems" ADD COLUMN "support_contact" text;--> statement-breakpoint
ALTER TABLE "systems" ADD COLUMN "support_team_id" text;--> statement-breakpoint
ALTER TABLE "systems" ADD CONSTRAINT "systems_support_team_id_teams_id_fk" FOREIGN KEY ("support_team_id") REFERENCES "public"."teams"("id") ON DELETE set null ON UPDATE no action;