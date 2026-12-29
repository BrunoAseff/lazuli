import { createMcpTokenSchema, mcpTokenIdSchema, updateMcpTokenSchema } from "@lazuli/shared";
import type { FastifyPluginAsync } from "fastify";

import type { Auth } from "../auth/auth.ts";
import { requireSession } from "../auth/require-session.ts";
import type { Database } from "../database/client.ts";
import { createMutationAuthorizer, sendValidationError } from "../routes/route-helpers.ts";
import { createRequestRateLimiter } from "../security/request-rate-limiter.ts";
import {
  createMcpToken,
  deleteMcpToken,
  listMcpTokens,
  serializeMcpToken,
  updateMcpToken,
} from "./mcp-token-queries.ts";

type Options = { auth: Auth; database: Database; serverUrl: string; websiteUrl: string };

const notFound = { code: "MCP_TOKEN_NOT_FOUND", message: "Esta chave não foi encontrada." };

/** The keys a person manages in Settings for the AI agents they connect through MCP. */
export const createMcpTokenRoutes = ({
  auth,
  database,
  serverUrl,
  websiteUrl,
}: Options): FastifyPluginAsync =>
  async function mcpTokenRoutes(app) {
    const limiter = createRequestRateLimiter({ limit: 30, windowMs: 10 * 60_000 });
    const authorizeMutation = createMutationAuthorizer(auth, websiteUrl, limiter);
    const mcpUrl = new URL("/mcp", serverUrl).toString();

    app.get("/api/mcp-tokens", async (request, reply) => {
      const session = await requireSession(auth, request, reply);
      if (!session) return;
      const items = await listMcpTokens(database, session.user.id);
      return { items: items.map(serializeMcpToken), serverUrl: mcpUrl };
    });

    app.post("/api/mcp-tokens", async (request, reply) => {
      const session = await authorizeMutation(request, reply);
      if (!session) return;
      const input = createMcpTokenSchema.safeParse(request.body);
      if (!input.success) return sendValidationError(reply);
      const result = await createMcpToken(database, session.user.id, input.data);
      if (result.kind === "limit")
        return reply.status(403).send({
          code: "MCP_TOKEN_LIMIT_REACHED",
          message: "Você chegou ao limite de 20 chaves. Revogue uma que não usa mais.",
        });
      request.log.info(
        { tokenId: result.token.id, userId: session.user.id, scopes: result.token.scopes },
        "mcp token created",
      );
      return reply
        .status(201)
        .send({ token: serializeMcpToken(result.token), secret: result.secret });
    });

    app.patch("/api/mcp-tokens/:tokenId", async (request, reply) => {
      const session = await authorizeMutation(request, reply);
      if (!session) return;
      const tokenId = mcpTokenIdSchema.safeParse((request.params as { tokenId?: unknown }).tokenId);
      const input = updateMcpTokenSchema.safeParse(request.body);
      if (!tokenId.success || !input.success) return sendValidationError(reply);
      const token = await updateMcpToken(database, session.user.id, tokenId.data, input.data);
      if (!token) return reply.status(404).send(notFound);
      return serializeMcpToken(token);
    });

    app.delete("/api/mcp-tokens/:tokenId", async (request, reply) => {
      const session = await authorizeMutation(request, reply);
      if (!session) return;
      const tokenId = mcpTokenIdSchema.safeParse((request.params as { tokenId?: unknown }).tokenId);
      if (!tokenId.success) return sendValidationError(reply);
      if (!(await deleteMcpToken(database, session.user.id, tokenId.data)))
        return reply.status(404).send(notFound);
      request.log.info({ tokenId: tokenId.data, userId: session.user.id }, "mcp token revoked");
      return reply.status(204).send();
    });
  };
