import { createHash } from "node:crypto";

import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Auth } from "../auth/auth.ts";
import type { Database } from "../database/client.ts";
import { isAllowedRedirectUri, pkceMatches } from "./mcp-oauth-queries.ts";
import { createMcpOauthRoutes } from "./mcp-oauth-routes.ts";

const queries = vi.hoisted(() => ({
  createAuthorizationCode: vi.fn(),
  exchangeAuthorizationCode: vi.fn(),
  getOauthClient: vi.fn(),
  refreshAccessToken: vi.fn(),
  registerOauthClient: vi.fn(),
  revokeOauthToken: vi.fn(),
}));
vi.mock("./mcp-oauth-queries.ts", async (original) => ({
  ...(await original<typeof import("./mcp-oauth-queries.ts")>()),
  ...queries,
}));

const apps: ReturnType<typeof Fastify>[] = [];
const verifier = "a".repeat(43);
const challenge = createHash("sha256").update(verifier).digest("base64url");
const client = {
  id: "lzl_client_1",
  name: "ChatGPT",
  redirectUris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
  secretHash: null,
  createdAt: new Date("2026-12-29T12:00:00.000Z"),
};
const authorizeQuery = {
  response_type: "code",
  client_id: client.id,
  redirect_uri: client.redirectUris[0]!,
  code_challenge: challenge,
  code_challenge_method: "S256",
  state: "abc",
  scope: "quizzes:read quizzes:write unknown:scope",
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
    createMcpOauthRoutes({
      auth,
      database: {} as Database,
      serverUrl: "https://api.lazuli.test",
      websiteUrl: "https://lazuli.test",
    }),
  );
  return app;
};

afterEach(async () => {
  vi.clearAllMocks();
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

describe("OAuth helpers", () => {
  it("checks PKCE S256", () => {
    expect(pkceMatches(verifier, challenge)).toBe(true);
    expect(pkceMatches("b".repeat(43), challenge)).toBe(false);
    expect(pkceMatches("short", challenge)).toBe(false);
  });

  it("allows https redirects and http only on this machine", () => {
    expect(isAllowedRedirectUri("https://chatgpt.com/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost:6274/callback")).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://evil.example/cb")).toBe(false);
    expect(isAllowedRedirectUri("https://chatgpt.com/cb#fragment")).toBe(false);
    expect(isAllowedRedirectUri("javascript:alert(1)")).toBe(false);
  });
});

describe("OAuth for MCP", () => {
  it("publishes discovery metadata for the resource and the authorization server", async () => {
    const app = await register();
    const resource = await app.inject({ url: "/.well-known/oauth-protected-resource" });
    expect(resource.json()).toMatchObject({
      resource: "https://api.lazuli.test/mcp",
      authorization_servers: ["https://api.lazuli.test"],
    });
    const server = await app.inject({ url: "/.well-known/oauth-authorization-server" });
    expect(server.json()).toMatchObject({
      issuer: "https://api.lazuli.test",
      registration_endpoint: "https://api.lazuli.test/oauth/register",
      code_challenge_methods_supported: ["S256"],
    });
  });

  it("registers public and confidential clients, refusing unsafe redirects", async () => {
    queries.registerOauthClient.mockImplementation(async (_db, input) => ({
      client: { ...client, name: input.name, redirectUris: input.redirectUris },
      secret: input.confidential ? "lzl_secret_x" : null,
    }));
    const app = await register();
    const unsafe = await app.inject({
      method: "POST",
      url: "/oauth/register",
      payload: { redirect_uris: ["http://evil.example/cb"] },
    });
    expect(unsafe.statusCode).toBe(400);
    const publicClient = await app.inject({
      method: "POST",
      url: "/oauth/register",
      payload: {
        client_name: "ChatGPT",
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: "none",
      },
    });
    expect(publicClient.statusCode).toBe(201);
    expect(publicClient.json()).not.toHaveProperty("client_secret");
    const confidential = await app.inject({
      method: "POST",
      url: "/oauth/register",
      payload: { redirect_uris: client.redirectUris },
    });
    expect(confidential.json()).toMatchObject({
      client_secret: "lzl_secret_x",
      token_endpoint_auth_method: "client_secret_basic",
    });
  });

  it("sends a valid request to the consent page and never redirects to an unknown address", async () => {
    queries.getOauthClient.mockResolvedValue(client);
    const app = await register();
    const valid = await app.inject({
      url: `/oauth/authorize?${new URLSearchParams(authorizeQuery).toString()}`,
    });
    expect(valid.statusCode).toBe(302);
    expect(valid.headers.location).toMatch(/^https:\/\/lazuli\.test\/oauth\/authorize\?/);
    const unknownRedirect = await app.inject({
      url: `/oauth/authorize?${new URLSearchParams({ ...authorizeQuery, redirect_uri: "https://evil.example/cb" }).toString()}`,
    });
    expect(unknownRedirect.statusCode).toBe(400);
    const noPkce = await app.inject({
      url: `/oauth/authorize?${new URLSearchParams({ ...authorizeQuery, code_challenge_method: "plain" }).toString()}`,
    });
    expect(noPkce.statusCode).toBe(302);
    expect(noPkce.headers.location).toContain("error=invalid_request");
  });

  it("shows the consent page what was asked and gives back a code on approval", async () => {
    queries.getOauthClient.mockResolvedValue(client);
    queries.createAuthorizationCode.mockResolvedValue("lzl_code_1");
    const app = await register();
    const info = await app.inject({
      url: `/api/mcp-oauth/authorization?${new URLSearchParams(authorizeQuery).toString()}`,
    });
    expect(info.json()).toEqual({
      client: { id: client.id, name: "ChatGPT", redirectHost: "chatgpt.com" },
      requestedScopes: ["quizzes:read", "quizzes:write"],
    });
    const approved = await app.inject({
      method: "POST",
      url: "/api/mcp-oauth/authorization",
      headers: { origin: "https://lazuli.test" },
      payload: { request: authorizeQuery, approved: true, scopes: ["quizzes:read"] },
    });
    const redirect = new URL(approved.json().redirectTo);
    expect(redirect.searchParams.get("code")).toBe("lzl_code_1");
    expect(redirect.searchParams.get("state")).toBe("abc");
    expect(queries.createAuthorizationCode).toHaveBeenCalledWith(expect.anything(), {
      clientId: client.id,
      userId: "user-1",
      redirectUri: authorizeQuery.redirect_uri,
      codeChallenge: challenge,
      scopes: ["quizzes:read"],
    });
    const denied = await app.inject({
      method: "POST",
      url: "/api/mcp-oauth/authorization",
      headers: { origin: "https://lazuli.test" },
      payload: { request: authorizeQuery, approved: false },
    });
    expect(new URL(denied.json().redirectTo).searchParams.get("error")).toBe("access_denied");
  });

  it("trades a code for tokens over a form-encoded request", async () => {
    queries.getOauthClient.mockResolvedValue(client);
    queries.exchangeAuthorizationCode.mockResolvedValue({
      accessToken: "lzl_mcp_a",
      refreshToken: "lzl_mcpr_r",
      scopes: ["quizzes:read"],
    });
    const app = await register();
    const response = await app.inject({
      method: "POST",
      url: "/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams({
        grant_type: "authorization_code",
        code: "lzl_code_1",
        client_id: client.id,
        redirect_uri: authorizeQuery.redirect_uri,
        code_verifier: verifier,
      }).toString(),
    });
    expect(response.json()).toEqual({
      access_token: "lzl_mcp_a",
      token_type: "Bearer",
      expires_in: 3600,
      refresh_token: "lzl_mcpr_r",
      scope: "quizzes:read",
    });
  });

  it("answers bad grants, unknown grant types and wrong client secrets per RFC 6749", async () => {
    queries.getOauthClient.mockResolvedValue(client);
    queries.refreshAccessToken.mockResolvedValue(null);
    const app = await register();
    const form = (fields: Record<string, string>) => ({
      method: "POST" as const,
      url: "/oauth/token",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: new URLSearchParams(fields).toString(),
    });
    const used = await app.inject(
      form({ grant_type: "refresh_token", refresh_token: "lzl_mcpr_old", client_id: client.id }),
    );
    expect(used.statusCode).toBe(400);
    expect(used.json().error).toBe("invalid_grant");
    const unsupported = await app.inject(form({ grant_type: "password", client_id: client.id }));
    expect(unsupported.json().error).toBe("unsupported_grant_type");
    queries.getOauthClient.mockResolvedValue({ ...client, secretHash: "0".repeat(64) });
    const wrongSecret = await app.inject(
      form({ grant_type: "refresh_token", client_id: client.id, client_secret: "nope" }),
    );
    expect(wrongSecret.statusCode).toBe(401);
    expect(wrongSecret.json().error).toBe("invalid_client");
  });
});
