CREATE TYPE "public"."download_log_reason" AS ENUM('pin_accepted', 'file_sent', 'wrong_pin', 'too_many_attempts', 'no_release', 'invalid_token', 'expired_token', 'release_changed');--> statement-breakpoint
CREATE TYPE "public"."release_platform" AS ENUM('windows');--> statement-breakpoint
ALTER TYPE "public"."unlock_method" ADD VALUE 'upload_release';--> statement-breakpoint
ALTER TYPE "public"."unlock_method" ADD VALUE 'install_update';--> statement-breakpoint
CREATE TABLE "app_release_files" (
	"release_id" uuid PRIMARY KEY NOT NULL,
	"bytes" "bytea" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_releases" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"version" text NOT NULL,
	"platform" "release_platform" DEFAULT 'windows' NOT NULL,
	"size" integer NOT NULL,
	"sha256" text NOT NULL,
	"filename" text NOT NULL,
	"client_ip" text,
	CONSTRAINT "app_releases_version_unique" UNIQUE("version")
);
--> statement-breakpoint
CREATE TABLE "download_pin_state" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"secret" text NOT NULL,
	"generation" integer DEFAULT 0 NOT NULL,
	"step_hours" integer DEFAULT 1 NOT NULL,
	"rotated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "installer_download_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"release_id" uuid,
	"success" boolean NOT NULL,
	"reason" "download_log_reason" NOT NULL,
	"client_ip" text
);
--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "agent_client" text;--> statement-breakpoint
ALTER TABLE "devices" ADD COLUMN "agent_os" text;--> statement-breakpoint
ALTER TABLE "app_release_files" ADD CONSTRAINT "app_release_files_release_id_app_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."app_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "installer_download_log" ADD CONSTRAINT "installer_download_log_release_id_app_releases_id_fk" FOREIGN KEY ("release_id") REFERENCES "public"."app_releases"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "installer_download_log_ip_idx" ON "installer_download_log" USING btree ("client_ip","created_at");