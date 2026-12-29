import type { McpScope } from "@lazuli/shared";
import type { FastifyPluginAsync, FastifyReply } from "fastify";

import type { Database } from "../database/client.ts";
import { getLegalStatus } from "../legal/legal-service.ts";
import { createRequestRateLimiter } from "../security/request-rate-limiter.ts";
import { handleMcpMessage, JSON_RPC, type JsonRpcId } from "./mcp-protocol.ts";
import { authenticateMcpToken, type McpPrincipal } from "./mcp-token-queries.ts";
import { mcpTools } from "./mcp-tools.ts";

type Options = {
  database: Database;
  enforceCommercialLimits?: boolean;
  /** The API's public address, to point agents at the OAuth metadata. */
  serverUrl: string;
  websiteUrl: string;
  /** Who holds a key, for tests; defaults to looking the key up. */
  authenticate?: (secret: string) => Promise<McpPrincipal | null>;
  legalAccepted?: (userId: string) => Promise<boolean>;
};

/** Up to 100 questions of 10,000 characters fit in one call. */
const BODY_LIMIT = 4 * 1024 * 1024;
const MAX_BATCH_MESSAGES = 20;

const rpcError = (
  reply: FastifyReply,
  status: number,
  code: number,
  message: string,
  id: JsonRpcId = null,
) => reply.status(status).send({ jsonrpc: "2.0", id, error: { code, message } });

/**
 * The MCP endpoint AI agents connect to, at /mcp on the API. An agent authenticates with an access
 * key the person created in Settings (Authorization: Bearer lzl_mcp_...) and only reaches the
 * tools that key's permissions allow, as that person.
 */
export const createMcpRoutes = ({
  authenticate,
  database,
  enforceCommercialLimits = true,
  legalAccepted = async (userId) => (await getLegalStatus(database, userId)).accepted,
  serverUrl,
  websiteUrl,
}: Options): FastifyPluginAsync =>
  async function mcpRoutes(app) {
    const findPrincipal =
      authenticate ?? ((secret: string) => authenticateMcpToken(database, secret));
    const limiter = createRequestRateLimiter({ limit: 120, windowMs: 60_000 });
    const trustedOrigin = new URL(websiteUrl).origin;
    const resourceMetadata = new URL("/.well-known/oauth-protected-resource", serverUrl).toString();

    app.post(
      "/mcp",
      {
        bodyLimit: BODY_LIMIT,
        errorHandler: (error, request, reply) => {
          const status = (error as { statusCode?: number }).statusCode ?? 500;
          if (status === 400 || status === 415)
            return rpcError(reply, 400, JSON_RPC.parseError, "Send a JSON-RPC message as JSON.");
          if (status === 413) return rpcError(reply, 413, JSON_RPC.invalidRequest, "Too large.");
          request.log.error({ err: error }, "mcp request failed");
          return rpcError(reply, 500, JSON_RPC.internalError, "Internal error.");
        },
      },
      async (request, reply) => {
        // A browser page may only reach the endpoint from Lazúli itself (DNS rebinding).
        const origin = request.headers.origin;
        if (origin && origin !== trustedOrigin)
          return rpcError(reply, 403, JSON_RPC.invalidRequest, "Origin not allowed.");

        const header = request.headers.authorization ?? "";
        const secret = /^Bearer\s+(\S+)$/i.exec(header)?.[1];
        const principal = secret ? await findPrincipal(secret) : null;
        if (!principal) {
          reply.header(
            "WWW-Authenticate",
            `Bearer realm="lazuli", resource_metadata="${resourceMetadata}"${secret ? ', error="invalid_token"' : ""}`,
          );
          return rpcError(
            reply,
            401,
            JSON_RPC.invalidRequest,
            "Missing, expired or revoked access key. Create one in Lazúli: Configurações > Agentes de IA.",
          );
        }
        if (!limiter.consume(principal.tokenId))
          return rpcError(reply, 429, JSON_RPC.invalidRequest, "Too many requests. Slow down.");
        if (!(await legalAccepted(principal.userId)))
          return rpcError(
            reply,
            403,
            JSON_RPC.invalidRequest,
            "Accept Lazúli's Terms of Use in the app before using MCP.",
          );

        const dispatch = {
          tools: mcpTools,
          allowed: (scope: McpScope) => principal.scopes.has(scope),
          context: { database, userId: principal.userId, enforceCommercialLimits },
          log: {
            error: (context: Record<string, unknown>, message: string) =>
              request.log.error({ ...context, tokenId: principal.tokenId }, message),
            info: (context: Record<string, unknown>, message: string) =>
              request.log.info({ ...context, tokenId: principal.tokenId }, message),
          },
        };
        const body = request.body;
        if (Array.isArray(body)) {
          if (!body.length || body.length > MAX_BATCH_MESSAGES)
            return rpcError(reply, 400, JSON_RPC.invalidRequest, "Invalid batch.");
          const responses = [];
          for (const message of body) {
            const response = await handleMcpMessage(message, dispatch);
            if (response) responses.push(response);
          }
          return responses.length ? reply.send(responses) : reply.status(202).send();
        }
        const response = await handleMcpMessage(body, dispatch);
        return response ? reply.send(response) : reply.status(202).send();
      },
    );

    // This server never opens a stream of its own and keeps no session to end.
    const notAllowed = async (_request: unknown, reply: FastifyReply) =>
      reply.header("Allow", "POST").status(405).send();
    app.get("/mcp", notAllowed);
    app.delete("/mcp", notAllowed);
  };
