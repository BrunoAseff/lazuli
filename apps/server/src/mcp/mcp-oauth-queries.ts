import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

import { MCP_TOKEN_PREFIX, type McpScope } from "@lazuli/shared";
import { and, eq, gt, lt } from "drizzle-orm";

import type { Database } from "../database/client.ts";
import { mcpAccessToken, mcpOauthClient, mcpOauthCode } from "../database/schema/index.ts";
import { generateMcpToken, hashMcpToken } from "./mcp-token-queries.ts";

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1_000;
const CODE_TTL_MS = 10 * 60 * 1_000;
const REFRESH_TOKEN_PREFIX = "lzl_mcpr_";
const DISPLAY_PREFIX_LENGTH = MCP_TOKEN_PREFIX.length + 4;

const random = (prefix = "") => `${prefix}${randomBytes(32).toString("base64url")}`;

/** PKCE (RFC 7636): the verifier hashed with SHA-256 must give the challenge sent at the start. */
export const pkceMatches = (verifier: string, challenge: string) => {
  if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  const computed = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
};

/**
 * Where an app may send the person back: https, or http only to this machine (desktop apps and
 * local tools), never with a fragment.
 */
export const isAllowedRedirectUri = (value: string) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
};

export const registerOauthClient = async (
  database: Database,
  input: { name: string; redirectUris: string[]; confidential: boolean },
) => {
  const id = random("lzl_client_");
  const secret = input.confidential ? random("lzl_secret_") : null;
  const [client] = await database
    .insert(mcpOauthClient)
    .values({
      id,
      name: input.name,
      redirectUris: input.redirectUris,
      secretHash: secret ? hashMcpToken(secret) : null,
    })
    .returning();
  return { client: client!, secret };
};

export const getOauthClient = async (database: Database, clientId: string) => {
  const [client] = await database
    .select()
    .from(mcpOauthClient)
    .where(eq(mcpOauthClient.id, clientId))
    .limit(1);
  return client ?? null;
};

/** A confidential client proves itself with its secret; a public one only names itself. */
export const clientSecretMatches = (secretHash: string | null, secret: string | undefined) => {
  if (secretHash === null) return true;
  if (!secret) return false;
  const given = Buffer.from(hashMcpToken(secret));
  const expected = Buffer.from(secretHash);
  return given.length === expected.length && timingSafeEqual(given, expected);
};

export const createAuthorizationCode = async (
  database: Database,
  input: {
    clientId: string;
    userId: string;
    redirectUri: string;
    codeChallenge: string;
    scopes: McpScope[];
  },
  now = new Date(),
) => {
  const code = random("lzl_code_");
  // Codes nobody traded in: cleared as new ones are made.
  await database.delete(mcpOauthCode).where(lt(mcpOauthCode.expiresAt, now));
  await database.insert(mcpOauthCode).values({
    ...input,
    codeHash: hashMcpToken(code),
    expiresAt: new Date(now.getTime() + CODE_TTL_MS),
  });
  return code;
};

const tokenPair = (now: Date) => {
  const accessToken = generateMcpToken();
  const refreshToken = random(REFRESH_TOKEN_PREFIX);
  return {
    accessToken,
    refreshToken,
    values: {
      tokenHash: hashMcpToken(accessToken),
      tokenPrefix: accessToken.slice(0, DISPLAY_PREFIX_LENGTH),
      expiresAt: new Date(now.getTime() + ACCESS_TOKEN_TTL_SECONDS * 1_000),
      refreshTokenHash: hashMcpToken(refreshToken),
      refreshExpiresAt: new Date(now.getTime() + REFRESH_TOKEN_TTL_MS),
      updatedAt: now,
    },
  };
};

/**
 * Trades a code for tokens, once: the code is deleted as it is read. A new connection of the same
 * app replaces the person's previous one, so reconnecting never piles up entries.
 */
export const exchangeAuthorizationCode = async (
  database: Database,
  input: { code: string; clientId: string; redirectUri: string; codeVerifier: string },
  now = new Date(),
) =>
  database.transaction(async (tx) => {
    const [code] = await tx
      .delete(mcpOauthCode)
      .where(eq(mcpOauthCode.codeHash, hashMcpToken(input.code)))
      .returning();
    if (
      !code ||
      code.expiresAt <= now ||
      code.clientId !== input.clientId ||
      code.redirectUri !== input.redirectUri ||
      !pkceMatches(input.codeVerifier, code.codeChallenge)
    )
      return null;
    const [client] = await tx
      .select({ name: mcpOauthClient.name })
      .from(mcpOauthClient)
      .where(eq(mcpOauthClient.id, code.clientId))
      .limit(1);
    await tx
      .delete(mcpAccessToken)
      .where(
        and(eq(mcpAccessToken.userId, code.userId), eq(mcpAccessToken.clientId, code.clientId)),
      );
    const pair = tokenPair(now);
    await tx.insert(mcpAccessToken).values({
      id: crypto.randomUUID(),
      userId: code.userId,
      clientId: code.clientId,
      name: client?.name ?? "App conectado",
      scopes: code.scopes,
      createdAt: now,
      ...pair.values,
    });
    return { accessToken: pair.accessToken, refreshToken: pair.refreshToken, scopes: code.scopes };
  });

/** A refresh token renews the connection and is replaced: each one works a single time. */
export const refreshAccessToken = async (
  database: Database,
  input: { refreshToken: string; clientId: string },
  now = new Date(),
) => {
  if (!input.refreshToken.startsWith(REFRESH_TOKEN_PREFIX)) return null;
  const pair = tokenPair(now);
  const [row] = await database
    .update(mcpAccessToken)
    .set(pair.values)
    .where(
      and(
        eq(mcpAccessToken.refreshTokenHash, hashMcpToken(input.refreshToken)),
        eq(mcpAccessToken.clientId, input.clientId),
        gt(mcpAccessToken.refreshExpiresAt, now),
      ),
    )
    .returning({ scopes: mcpAccessToken.scopes });
  return row
    ? { accessToken: pair.accessToken, refreshToken: pair.refreshToken, scopes: row.scopes }
    : null;
};

/** RFC 7009: an app hands back a token it no longer needs; the whole connection ends. */
export const revokeOauthToken = async (database: Database, token: string, clientId: string) => {
  const hash = hashMcpToken(token);
  const column = token.startsWith(REFRESH_TOKEN_PREFIX)
    ? mcpAccessToken.refreshTokenHash
    : mcpAccessToken.tokenHash;
  await database
    .delete(mcpAccessToken)
    .where(and(eq(column, hash), eq(mcpAccessToken.clientId, clientId)));
};
