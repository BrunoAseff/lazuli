CREATE TABLE "mcp_access_token" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"name" text NOT NULL,
	"token_hash" text NOT NULL,
	"token_prefix" text NOT NULL,
	"scopes" text[] NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mcp_access_token_scopes_check" CHECK (cardinality("mcp_access_token"."scopes") > 0)
);
--> statement-breakpoint
ALTER TABLE "mcp_access_token" ADD CONSTRAINT "mcp_access_token_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mcp_access_token_hash_idx" ON "mcp_access_token" USING btree ("token_hash");--> statement-breakpoint
CREATE INDEX "mcp_access_token_user_created_idx" ON "mcp_access_token" USING btree ("user_id","created_at");