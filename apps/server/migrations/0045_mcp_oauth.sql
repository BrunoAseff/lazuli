CREATE TABLE "mcp_oauth_client" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"redirect_uris" text[] NOT NULL,
	"secret_hash" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_oauth_code" (
	"code_hash" text PRIMARY KEY NOT NULL,
	"client_id" text NOT NULL,
	"user_id" text NOT NULL,
	"redirect_uri" text NOT NULL,
	"code_challenge" text NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "mcp_access_token" ADD COLUMN "client_id" text;--> statement-breakpoint
ALTER TABLE "mcp_access_token" ADD COLUMN "refresh_token_hash" text;--> statement-breakpoint
ALTER TABLE "mcp_access_token" ADD COLUMN "refresh_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "mcp_oauth_code" ADD CONSTRAINT "mcp_oauth_code_client_id_mcp_oauth_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_oauth_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mcp_oauth_code" ADD CONSTRAINT "mcp_oauth_code_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "mcp_oauth_code_expires_idx" ON "mcp_oauth_code" USING btree ("expires_at");--> statement-breakpoint
ALTER TABLE "mcp_access_token" ADD CONSTRAINT "mcp_access_token_client_id_mcp_oauth_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."mcp_oauth_client"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_access_token_refresh_hash_idx" ON "mcp_access_token" USING btree ("refresh_token_hash");--> statement-breakpoint
CREATE INDEX "mcp_access_token_user_client_idx" ON "mcp_access_token" USING btree ("user_id","client_id");