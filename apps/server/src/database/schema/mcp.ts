import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

import { user } from "./auth.ts";

/**
 * A key the person created for an AI agent to reach their study material through MCP. Only the
 * SHA-256 of the secret is kept; the scopes say what the agent may do. Revoking deletes the row.
 */
export const mcpAccessToken = pgTable(
  "mcp_access_token",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    tokenPrefix: text("token_prefix").notNull(),
    scopes: text("scopes").array().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("mcp_access_token_hash_idx").on(table.tokenHash),
    index("mcp_access_token_user_created_idx").on(table.userId, table.createdAt),
    check("mcp_access_token_scopes_check", sql`cardinality(${table.scopes}) > 0`),
  ],
);
