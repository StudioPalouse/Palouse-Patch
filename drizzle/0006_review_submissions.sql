ALTER TABLE "artifacts" ADD COLUMN "review_status" text DEFAULT 'approved' NOT NULL;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "submitted_by_user_id" text;--> statement-breakpoint
ALTER TABLE "artifacts" ADD COLUMN "review_note" text;--> statement-breakpoint
ALTER TABLE "use_cases" ADD COLUMN "review_status" text DEFAULT 'approved' NOT NULL;--> statement-breakpoint
ALTER TABLE "use_cases" ADD COLUMN "submitted_by_user_id" text;--> statement-breakpoint
ALTER TABLE "use_cases" ADD COLUMN "review_note" text;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_submitted_by_user_id_user_id_fk" FOREIGN KEY ("submitted_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "use_cases" ADD CONSTRAINT "use_cases_submitted_by_user_id_user_id_fk" FOREIGN KEY ("submitted_by_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;