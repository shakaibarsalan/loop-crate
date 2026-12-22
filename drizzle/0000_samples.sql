CREATE TYPE "public"."sample_status" AS ENUM('processing', 'ready', 'failed');--> statement-breakpoint
CREATE TABLE "samples" (
	"id" uuid PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"status" "sample_status" DEFAULT 'processing' NOT NULL,
	"error" text,
	"created_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"queued_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	"seconds" real,
	"sample_rate" integer,
	"channels" integer,
	"bits" integer,
	"peak_db" real,
	"rms_db" real,
	"bpm" real,
	"peaks" "bytea",
	CONSTRAINT "samples_sha256_unique" UNIQUE("sha256")
);
--> statement-breakpoint
CREATE INDEX "samples_newest" ON "samples" USING btree ("created_at","id");--> statement-breakpoint
CREATE INDEX "samples_bpm" ON "samples" USING btree ("bpm");--> statement-breakpoint
CREATE INDEX "samples_waiting" ON "samples" USING btree ("queued_at") WHERE "samples"."status" = 'processing';