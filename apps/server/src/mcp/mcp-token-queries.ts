import { createHash, randomBytes } from "node:crypto";

import {
  MCP_TOKEN_PREFIX,
  MCP_TOKENS_PER_USER,
  type CreateMcpTokenInput,
  type McpScope,
  type UpdateMcpTokenInput,
} from "@lazuli/shared";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";

import type { Database, QueryExecutor } from "../database/client.ts";
import { mcpAccessToken, mcpOauthClient } from "../database/schema/index.ts";

/** How often a key's "last used" is written: once a minute is enough to show it, and cheap. */
const LAST_USED_RESOLUTION_MS = 60_000;
const DISPLAY_PREFIX_LENGTH = MCP_TOKEN_PREFIX.length + 4;

export const hashMcpToken = (secret: string) => createHash("sha256").update(secret).digest("hex");

export const generateMcpToken = () => `${MCP_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;

const selection = {
  id: mcpAccessToken.id,
  name: mcpAccessToken.name,
  prefix: mcpAccessToken.tokenPrefix,
  scopes: mcpAccessToken.scopes,
  createdAt: mcpAccessToken.createdAt,
  lastUsedAt: mcpAccessToken.lastUsedAt,
  expiresAt: mcpAccessToken.expiresAt,
  refreshExpiresAt: mcpAccessToken.refreshExpiresAt,
  clientName: mcpOauthClient.name,
};

type Row = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  refreshExpiresAt: Date | null;
  clientName: string | null;
};

/**
 * A key or an OAuth connection as Settings shows it. A connection's access token lasts an hour and
 * renews itself, so what it shows as the end is its refresh token's.
 */
export const serializeMcpToken = (row: Row) => ({
  id: row.id,
  name: row.name,
  client: row.clientName === null ? null : { name: row.clientName },
  prefix: row.prefix,
  scopes: row.scopes as McpScope[],
  createdAt: row.createdAt.toISOString(),
  lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
  expiresAt:
    (row.clientName === null ? row.expiresAt : row.refreshExpiresAt)?.toISOString() ?? null,
});

const selectTokens = (database: QueryExecutor) =>
  database
    .select(selection)
    .from(mcpAccessToken)
    .leftJoin(mcpOauthClient, eq(mcpOauthClient.id, mcpAccessToken.clientId));

export const listMcpTokens = async (database: Database, userId: string) =>
  selectTokens(database)
    .where(eq(mcpAccessToken.userId, userId))
    .orderBy(desc(mcpAccessToken.createdAt), desc(mcpAccessToken.id));

const getMcpToken = async (database: QueryExecutor, userId: string, tokenId: string) => {
  const [row] = await selectTokens(database)
    .where(and(eq(mcpAccessToken.id, tokenId), eq(mcpAccessToken.userId, userId)))
    .limit(1);
  return row ?? null;
};

export const createMcpToken = async (
  database: Database,
  userId: string,
  input: CreateMcpTokenInput,
  now = new Date(),
) =>
  database.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`mcp-tokens:${userId}`}))`);
    const [usage] = await tx
      .select({ value: count() })
      .from(mcpAccessToken)
      .where(and(eq(mcpAccessToken.userId, userId), isNull(mcpAccessToken.clientId)));
    if ((usage?.value ?? 0) >= MCP_TOKENS_PER_USER) return { kind: "limit" as const };
    const secret = generateMcpToken();
    const [row] = await tx
      .insert(mcpAccessToken)
      .values({
        id: crypto.randomUUID(),
        userId,
        name: input.name,
        tokenHash: hashMcpToken(secret),
        tokenPrefix: secret.slice(0, DISPLAY_PREFIX_LENGTH),
        scopes: input.scopes,
        expiresAt: input.expiresInDays
          ? new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1_000)
          : null,
        createdAt: now,
        updatedAt: now,
      })
      .returning({ id: mcpAccessToken.id });
    const token = await getMcpToken(tx, userId, row!.id);
    return { kind: "ok" as const, token: token!, secret };
  });

export const updateMcpToken = async (
  database: Database,
  userId: string,
  tokenId: string,
  input: UpdateMcpTokenInput,
) => {
  const [row] = await database
    .update(mcpAccessToken)
    .set({
      ...(input.name !== undefined && { name: input.name }),
      ...(input.scopes !== undefined && { scopes: input.scopes }),
      updatedAt: new Date(),
    })
    .where(and(eq(mcpAccessToken.id, tokenId), eq(mcpAccessToken.userId, userId)))
    .returning({ id: mcpAccessToken.id });
  return row ? getMcpToken(database, userId, row.id) : null;
};

export const deleteMcpToken = async (database: Database, userId: string, tokenId: string) => {
  const deleted = await database
    .delete(mcpAccessToken)
    .where(and(eq(mcpAccessToken.id, tokenId), eq(mcpAccessToken.userId, userId)))
    .returning({ id: mcpAccessToken.id });
  return deleted.length > 0;
};

/**
 * The key behind a secret an agent sent, while it is valid: its owner and what it may do. Marks it
 * used. The scopes are read on every request, so narrowing them applies at once.
 */
export const authenticateMcpToken = async (
  database: Database,
  secret: string,
  now = new Date(),
) => {
  if (!secret.startsWith(MCP_TOKEN_PREFIX) || secret.length > 128) return null;
  const [row] = await database
    .select({
      id: mcpAccessToken.id,
      userId: mcpAccessToken.userId,
      scopes: mcpAccessToken.scopes,
      expiresAt: mcpAccessToken.expiresAt,
      lastUsedAt: mcpAccessToken.lastUsedAt,
    })
    .from(mcpAccessToken)
    .where(eq(mcpAccessToken.tokenHash, hashMcpToken(secret)))
    .limit(1);
  if (!row || (row.expiresAt && row.expiresAt <= now)) return null;
  if (!row.lastUsedAt || now.getTime() - row.lastUsedAt.getTime() > LAST_USED_RESOLUTION_MS)
    await database
      .update(mcpAccessToken)
      .set({ lastUsedAt: now })
      .where(eq(mcpAccessToken.id, row.id));
  return { tokenId: row.id, userId: row.userId, scopes: new Set(row.scopes as McpScope[]) };
};

export type McpPrincipal = NonNullable<Awaited<ReturnType<typeof authenticateMcpToken>>>;
