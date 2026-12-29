import { sql } from "drizzle-orm";
import { check, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

import { user } from "./auth.ts";

/**
 * An app that registered itself to connect through OAuth (RFC 7591), such as ChatGPT. Public clients
 * (PKCE only) have no secret; confidential ones keep the SHA-256 of theirs.
 */
export const mcpOauthClient = pgTable("mcp_oauth_client", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  secretHash: text("secret_hash"),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** A one-time code the person's consent gave an app, traded for tokens within ten minutes. */
export const mcpOauthCode = pgTable(
  "mcp_oauth_code",
  {
    codeHash: text("code_hash").primaryKey(),
    clientId: text("client_id")
      .notNull()
      .references(() => mcpOauthClient.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    redirectUri: text("redirect_uri").notNull(),
    codeChallenge: text("code_challenge").notNull(),
    scopes: text("scopes").array().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("mcp_oauth_code_expires_idx").on(table.expiresAt)],
);

/**
 * A key the person created for an AI agent to reach their study material through MCP. Only the
 * SHA-256 of the secret is kept; the scopes say what the agent may do. Revoking deletes the row.
 * A connection made through OAuth is a row too, with its app, an access token that lasts an hour
 * (expiresAt) and a refresh token that renews both.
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
    clientId: text("client_id").references(() => mcpOauthClient.id, { onDelete: "cascade" }),
    refreshTokenHash: text("refresh_token_hash"),
    refreshExpiresAt: timestamp("refresh_expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("mcp_access_token_hash_idx").on(table.tokenHash),
    uniqueIndex("mcp_access_token_refresh_hash_idx").on(table.refreshTokenHash),
    index("mcp_access_token_user_client_idx").on(table.userId, table.clientId),
    index("mcp_access_token_user_created_idx").on(table.userId, table.createdAt),
    check("mcp_access_token_scopes_check", sql`cardinality(${table.scopes}) > 0`),
  ],
);
