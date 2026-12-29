import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Auth } from "../auth/auth.ts";
import type { Database } from "../database/client.ts";
import { createMcpTokenRoutes } from "./mcp-token-routes.ts";
import { generateMcpToken, hashMcpToken } from "./mcp-token-queries.ts";

const queries = vi.hoisted(() => ({
  createMcpToken: vi.fn(),
  deleteMcpToken: vi.fn(),
  listMcpTokens: vi.fn(),
  updateMcpToken: vi.fn(),
}));
vi.mock("./mcp-token-queries.ts", async (original) => ({
  ...(await original<typeof import("./mcp-token-queries.ts")>()),
  ...queries,
}));

const tokenId = "2a36ca27-f1e7-4b07-bd5a-bf831fee8f62";
const apps: ReturnType<typeof Fastify>[] = [];
const origin = { origin: "http://localhost:3000" };
const row = {
  id: tokenId,
  name: "Claude",
  prefix: "lzl_mcp_abcd",
  scopes: ["quizzes:read"],
  createdAt: new Date("2026-12-29T12:00:00.000Z"),
  lastUsedAt: null,
  expiresAt: null,
  refreshExpiresAt: null,
  clientName: null,
};

const register = async () => {
  const app = Fastify({ logger: false });
  apps.push(app);
  const auth = {
    api: {
      getSession: vi.fn().mockResolvedValue({
        session: { id: "session-1" },
        user: { id: "user-1", email: "ana@example.com", name: "Ana" },
      }),
    },
  } as unknown as Auth;
  await app.register(
    createMcpTokenRoutes({
      auth,
      database: {} as Database,
      serverUrl: "http://localhost:3001",
      websiteUrl: "http://localhost:3000",
    }),
  );
  return app;
};

afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("MCP access keys", () => {
  it("makes keys that are recognizable and stored only as a hash", () => {
    const secret = generateMcpToken();
    expect(secret).toMatch(/^lzl_mcp_[\w-]{43}$/);
    expect(hashMcpToken(secret)).toMatch(/^[0-9a-f]{64}$/);
    expect(generateMcpToken()).not.toBe(secret);
  });

  it("lists keys with the address agents connect to", async () => {
    queries.listMcpTokens.mockResolvedValue([row]);
    const app = await register();
    const response = await app.inject({ method: "GET", url: "/api/mcp-tokens" });
    expect(response.json()).toEqual({
      items: [
        {
          id: row.id,
          name: row.name,
          client: null,
          prefix: row.prefix,
          scopes: row.scopes,
          createdAt: "2026-12-29T12:00:00.000Z",
          lastUsedAt: null,
          expiresAt: null,
        },
      ],
      serverUrl: "http://localhost:3001/mcp",
    });
  });

  it("creates a key, showing its secret once, with scopes in a fixed order", async () => {
    queries.createMcpToken.mockResolvedValue({ kind: "ok", token: row, secret: "lzl_mcp_secret" });
    const app = await register();
    const response = await app.inject({
      method: "POST",
      url: "/api/mcp-tokens",
      headers: origin,
      payload: { name: "  Claude  ", scopes: ["quizzes:write", "quizzes:read"], expiresInDays: 30 },
    });
    expect(response.statusCode).toBe(201);
    expect(response.json().secret).toBe("lzl_mcp_secret");
    expect(queries.createMcpToken).toHaveBeenCalledWith(expect.anything(), "user-1", {
      name: "Claude",
      scopes: ["quizzes:read", "quizzes:write"],
      expiresInDays: 30,
    });
  });

  it("refuses unknown scopes, an empty key and other sites", async () => {
    const app = await register();
    const invalid = await app.inject({
      method: "POST",
      url: "/api/mcp-tokens",
      headers: origin,
      payload: { name: "Claude", scopes: ["admin"], expiresInDays: null },
    });
    expect(invalid.statusCode).toBe(400);
    const empty = await app.inject({
      method: "POST",
      url: "/api/mcp-tokens",
      headers: origin,
      payload: { name: "Claude", scopes: [], expiresInDays: null },
    });
    expect(empty.statusCode).toBe(400);
    const foreign = await app.inject({
      method: "POST",
      url: "/api/mcp-tokens",
      headers: { origin: "https://evil.example" },
      payload: { name: "Claude", scopes: ["quizzes:read"], expiresInDays: null },
    });
    expect(foreign.statusCode).toBe(403);
    expect(queries.createMcpToken).not.toHaveBeenCalled();
  });

  it("revokes only the person's own key", async () => {
    queries.deleteMcpToken.mockResolvedValue(false);
    const app = await register();
    const response = await app.inject({
      method: "DELETE",
      url: `/api/mcp-tokens/${tokenId}`,
      headers: origin,
    });
    expect(response.statusCode).toBe(404);
    expect(queries.deleteMcpToken).toHaveBeenCalledWith(expect.anything(), "user-1", tokenId);
  });
});
