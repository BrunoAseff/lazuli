ALTER TABLE "document_import" ADD COLUMN "manual_retries" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "document_import" ADD COLUMN "last_retried_at" timestamp with time zone;