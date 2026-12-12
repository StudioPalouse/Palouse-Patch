CREATE TABLE "incident_impacts" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"incident_id" text NOT NULL,
	"system_id" text NOT NULL,
	"impact" text DEFAULT 'unknown' NOT NULL,
	"vendor_response" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "security_incidents" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"severity" text DEFAULT 'medium' NOT NULL,
	"status" text DEFAULT 'investigating' NOT NULL,
	"occurred_on" date,
	"vendor_id" text,
	"source_url" text,
	"references" text,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "system_updates" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"system_id" text NOT NULL,
	"status" text NOT NULL,
	"message" text NOT NULL,
	"author_user_id" text,
	"author_label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "vendors" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"website" text,
	"status_page_url" text,
	"security_url" text,
	"contact_name" text,
	"contact_email" text,
	"contact_phone" text,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "systems" ADD COLUMN "kind" text DEFAULT 'system' NOT NULL;--> statement-breakpoint
ALTER TABLE "systems" ADD COLUMN "vendor_id" text;--> statement-breakpoint
ALTER TABLE "systems" ADD COLUMN "status_page_url" text;--> statement-breakpoint
ALTER TABLE "incident_impacts" ADD CONSTRAINT "incident_impacts_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_impacts" ADD CONSTRAINT "incident_impacts_incident_id_security_incidents_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."security_incidents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_impacts" ADD CONSTRAINT "incident_impacts_system_id_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "public"."systems"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_incidents" ADD CONSTRAINT "security_incidents_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "security_incidents" ADD CONSTRAINT "security_incidents_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_updates" ADD CONSTRAINT "system_updates_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_updates" ADD CONSTRAINT "system_updates_system_id_systems_id_fk" FOREIGN KEY ("system_id") REFERENCES "public"."systems"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "system_updates" ADD CONSTRAINT "system_updates_author_user_id_user_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendors" ADD CONSTRAINT "vendors_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "incident_impacts_unique_idx" ON "incident_impacts" USING btree ("incident_id","system_id");--> statement-breakpoint
CREATE INDEX "incident_impacts_system_idx" ON "incident_impacts" USING btree ("system_id");--> statement-breakpoint
CREATE INDEX "security_incidents_org_idx" ON "security_incidents" USING btree ("organization_id","status");--> statement-breakpoint
CREATE INDEX "security_incidents_vendor_idx" ON "security_incidents" USING btree ("vendor_id");--> statement-breakpoint
CREATE INDEX "system_updates_system_idx" ON "system_updates" USING btree ("system_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "vendors_org_name_idx" ON "vendors" USING btree ("organization_id",lower("name"));--> statement-breakpoint
ALTER TABLE "systems" ADD CONSTRAINT "systems_vendor_id_vendors_id_fk" FOREIGN KEY ("vendor_id") REFERENCES "public"."vendors"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "systems_vendor_idx" ON "systems" USING btree ("vendor_id");--> statement-breakpoint
-- Turn each org's distinct vendor names on systems into vendor records (case-insensitive), then link them.
INSERT INTO "vendors" ("id", "organization_id", "name")
SELECT gen_random_uuid()::text, d."organization_id", d."name"
FROM (
	SELECT DISTINCT ON ("organization_id", lower(trim("vendor"))) "organization_id", trim("vendor") AS "name"
	FROM "systems"
	WHERE "vendor" IS NOT NULL AND trim("vendor") <> ''
	ORDER BY "organization_id", lower(trim("vendor")), "created_at"
) d;--> statement-breakpoint
UPDATE "systems" s
SET "vendor_id" = v."id", "vendor" = v."name"
FROM "vendors" v
WHERE v."organization_id" = s."organization_id" AND lower(v."name") = lower(trim(s."vendor"));
--> statement-breakpoint
UPDATE "systems" SET "vendor" = NULL WHERE "vendor_id" IS NULL AND "vendor" IS NOT NULL;
