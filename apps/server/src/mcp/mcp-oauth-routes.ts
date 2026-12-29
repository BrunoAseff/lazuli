import {
  decideMcpOauthAuthorizationSchema,
  MCP_SCOPES,
  MCP_READ_SCOPES,
  mcpOauthAuthorizationRequestSchema,
  parseMcpScopeString,
  type McpOauthAuthorizationRequest,
} from "@lazuli/shared";
import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";

import type { Auth } from "../auth/auth.ts";
import { requireSession } from "../auth/require-session.ts";
import type { Database } from "../database/client.ts";
import { createMutationAuthorizer, sendValidationError } from "../routes/route-helpers.ts";
import { createRequestRateLimiter } from "../security/request-rate-limiter.ts";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  clientSecretMatches,
  createAuthorizationCode,
  exchangeAuthorizationCode,
  getOauthClient,
  isAllowedRedirectUri,
  refreshAccessToken,
  registerOauthClient,
  revokeOauthToken,
} from "./mcp-oauth-queries.ts";

type Options = { auth: Auth; database: Database; serverUrl: string; websiteUrl: string };

const registrationSchema = z.object({
  client_name: z.string().trim().min(1).max(100).optional(),
  redirect_uris: z.array(z.string().max(2_000)).min(1).max(10),
  token_endpoint_auth_method: z
    .enum(["none", "client_secret_post", "client_secret_basic"])
    .optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
});

const oauthError = (reply: FastifyReply, status: number, error: string, description: string) =>
  reply.status(status).send({ error, error_description: description });

/** client_id and client_secret from HTTP Basic, or from the form. */
const clientCredentials = (request: FastifyRequest, body: Record<string, unknown>) => {
  const basic = /^Basic\s+(.+)$/i.exec(request.headers.authorization ?? "")?.[1];
  if (basic) {
    const decoded = Buffer.from(basic, "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator > 0)
      return {
        clientId: decodeURIComponent(decoded.slice(0, separator)),
        clientSecret: decodeURIComponent(decoded.slice(separator + 1)),
      };
  }
  return {
    clientId: typeof body.client_id === "string" ? body.client_id : undefined,
    clientSecret: typeof body.client_secret === "string" ? body.client_secret : undefined,
  };
};

const redirectWith = (redirectUri: string, params: Record<string, string | undefined>) => {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params))
    if (value !== undefined) url.searchParams.set(key, value);
  return url.toString();
};

/**
 * OAuth 2.1 for MCP clients that cannot take a pasted key, such as ChatGPT: discovery (RFC 9728 and
 * RFC 8414), dynamic client registration (RFC 7591), authorization code with PKCE S256, refresh
 * tokens that rotate, and revocation (RFC 7009). The person approves, and picks the permissions, on
 * a page of the website; each connection then shows in Settings with the keys.
 */
export const createMcpOauthRoutes = ({
  auth,
  database,
  serverUrl,
  websiteUrl,
}: Options): FastifyPluginAsync =>
  async function mcpOauthRoutes(app) {
    const issuer = new URL(serverUrl).origin;
    const resource = `${issuer}/mcp`;
    const publicLimiter = createRequestRateLimiter({ limit: 60, windowMs: 10 * 60_000 });
    const tokenLimiter = createRequestRateLimiter({ limit: 120, windowMs: 10 * 60_000 });
    const authorizeMutation = createMutationAuthorizer(
      auth,
      websiteUrl,
      createRequestRateLimiter({ limit: 30, windowMs: 10 * 60_000 }),
    );

    // Token and revocation requests are form-encoded (RFC 6749); only this plugin reads that.
    app.addContentTypeParser(
      "application/x-www-form-urlencoded",
      { parseAs: "string", bodyLimit: 16 * 1024 },
      (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))),
    );

    const protectedResource = async () => ({
      resource,
      authorization_servers: [issuer],
      scopes_supported: MCP_SCOPES,
      bearer_methods_supported: ["header"],
      resource_name: "Lazúli",
    });
    app.get("/.well-known/oauth-protected-resource", protectedResource);
    app.get("/.well-known/oauth-protected-resource/mcp", protectedResource);

    const authorizationServer = async () => ({
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      registration_endpoint: `${issuer}/oauth/register`,
      revocation_endpoint: `${issuer}/oauth/revoke`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
      revocation_endpoint_auth_methods_supported: [
        "none",
        "client_secret_post",
        "client_secret_basic",
      ],
      scopes_supported: MCP_SCOPES,
      service_documentation: websiteUrl,
    });
    app.get("/.well-known/oauth-authorization-server", authorizationServer);
    app.get("/.well-known/oauth-authorization-server/mcp", authorizationServer);
    app.get("/.well-known/openid-configuration", authorizationServer);

    app.post("/oauth/register", async (request, reply) => {
      if (!publicLimiter.consume(request.ip))
        return oauthError(reply, 429, "slow_down", "Too many registrations.");
      const input = registrationSchema.safeParse(request.body);
      if (!input.success)
        return oauthError(reply, 400, "invalid_client_metadata", "Invalid client metadata.");
      if (!input.data.redirect_uris.every(isAllowedRedirectUri))
        return oauthError(
          reply,
          400,
          "invalid_redirect_uri",
          "Redirect URIs must use https, or http on localhost.",
        );
      // RFC 7591 defaults to client_secret_basic when a client does not say.
      const method = input.data.token_endpoint_auth_method ?? "client_secret_basic";
      const { client, secret } = await registerOauthClient(database, {
        name: input.data.client_name ?? "App conectado",
        redirectUris: input.data.redirect_uris,
        confidential: method !== "none",
      });
      return reply.status(201).send({
        client_id: client.id,
        client_id_issued_at: Math.floor(client.createdAt.getTime() / 1_000),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        token_endpoint_auth_method: method,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        ...(secret && { client_secret: secret, client_secret_expires_at: 0 }),
      });
    });

    /** The request names a registered client and one of its redirect URIs, or nothing is sent back. */
    const checkClient = async (request: McpOauthAuthorizationRequest) => {
      const client = await getOauthClient(database, request.client_id);
      return client && client.redirectUris.includes(request.redirect_uri) ? client : null;
    };

    app.get("/oauth/authorize", async (request, reply) => {
      const query = request.query as Record<string, string | undefined>;
      const client =
        query.client_id && query.redirect_uri
          ? await getOauthClient(database, query.client_id)
          : null;
      if (!client || !client.redirectUris.includes(query.redirect_uri!))
        return reply
          .status(400)
          .type("text/plain; charset=utf-8")
          .send("Unknown app or redirect address. Connect again from the app.");
      const parsed = mcpOauthAuthorizationRequestSchema.safeParse(query);
      if (!parsed.success)
        return reply.redirect(
          redirectWith(query.redirect_uri!, {
            error: query.response_type !== "code" ? "unsupported_response_type" : "invalid_request",
            error_description: "Use response_type=code with a PKCE S256 code_challenge.",
            state: query.state,
            iss: issuer,
          }),
        );
      const consent = new URL("/oauth/authorize", websiteUrl);
      for (const [key, value] of Object.entries(parsed.data))
        if (value !== undefined) consent.searchParams.set(key, value);
      return reply.redirect(consent.toString());
    });

    // The website's consent page: which app, where it goes back to, what it asked for.
    app.get("/api/mcp-oauth/authorization", async (request, reply) => {
      const session = await requireSession(auth, request, reply);
      if (!session) return;
      const input = mcpOauthAuthorizationRequestSchema.safeParse(request.query);
      if (!input.success) return sendValidationError(reply);
      const client = await checkClient(input.data);
      if (!client)
        return reply
          .status(404)
          .send({ code: "OAUTH_CLIENT_NOT_FOUND", message: "Este app não está mais disponível." });
      const requested = parseMcpScopeString(input.data.scope);
      return {
        client: {
          id: client.id,
          name: client.name,
          redirectHost: new URL(input.data.redirect_uri).host,
        },
        requestedScopes: requested.length ? requested : MCP_READ_SCOPES,
      };
    });

    app.post("/api/mcp-oauth/authorization", async (request, reply) => {
      const session = await authorizeMutation(request, reply);
      if (!session) return;
      const input = decideMcpOauthAuthorizationSchema.safeParse(request.body);
      if (!input.success) return sendValidationError(reply);
      const { approved, request: oauth, scopes } = input.data;
      const client = await checkClient(oauth);
      if (!client)
        return reply
          .status(404)
          .send({ code: "OAUTH_CLIENT_NOT_FOUND", message: "Este app não está mais disponível." });
      if (!approved)
        return {
          redirectTo: redirectWith(oauth.redirect_uri, {
            error: "access_denied",
            state: oauth.state,
            iss: issuer,
          }),
        };
      const code = await createAuthorizationCode(database, {
        clientId: client.id,
        userId: session.user.id,
        redirectUri: oauth.redirect_uri,
        codeChallenge: oauth.code_challenge,
        scopes: scopes!,
      });
      request.log.info(
        { clientId: client.id, userId: session.user.id, scopes },
        "mcp oauth authorization granted",
      );
      return {
        redirectTo: redirectWith(oauth.redirect_uri, { code, state: oauth.state, iss: issuer }),
      };
    });

    app.post("/oauth/token", async (request, reply) => {
      if (!tokenLimiter.consume(request.ip))
        return oauthError(reply, 429, "slow_down", "Too many token requests.");
      const body = (request.body ?? {}) as Record<string, unknown>;
      const { clientId, clientSecret } = clientCredentials(request, body);
      const client = clientId ? await getOauthClient(database, clientId) : null;
      if (!client || !clientSecretMatches(client.secretHash, clientSecret)) {
        reply.header("WWW-Authenticate", 'Basic realm="lazuli"');
        return oauthError(reply, 401, "invalid_client", "Unknown client or wrong secret.");
      }
      const field = (name: string) => (typeof body[name] === "string" ? body[name] : "");
      const grant = field("grant_type");
      const result =
        grant === "authorization_code"
          ? await exchangeAuthorizationCode(database, {
              code: field("code"),
              clientId: client.id,
              redirectUri: field("redirect_uri"),
              codeVerifier: field("code_verifier"),
            })
          : grant === "refresh_token"
            ? await refreshAccessToken(database, {
                refreshToken: field("refresh_token"),
                clientId: client.id,
              })
            : undefined;
      if (result === undefined)
        return oauthError(reply, 400, "unsupported_grant_type", "Unsupported grant type.");
      if (!result)
        return oauthError(reply, 400, "invalid_grant", "Invalid, expired or used grant.");
      return reply.header("Pragma", "no-cache").send({
        access_token: result.accessToken,
        token_type: "Bearer",
        expires_in: ACCESS_TOKEN_TTL_SECONDS,
        refresh_token: result.refreshToken,
        scope: result.scopes.join(" "),
      });
    });

    app.post("/oauth/revoke", async (request, reply) => {
      if (!tokenLimiter.consume(request.ip))
        return oauthError(reply, 429, "slow_down", "Too many requests.");
      const body = (request.body ?? {}) as Record<string, unknown>;
      const { clientId, clientSecret } = clientCredentials(request, body);
      const client = clientId ? await getOauthClient(database, clientId) : null;
      if (!client || !clientSecretMatches(client.secretHash, clientSecret))
        return oauthError(reply, 401, "invalid_client", "Unknown client or wrong secret.");
      if (typeof body.token === "string") await revokeOauthToken(database, body.token, client.id);
      return reply.status(200).send();
    });
  };
