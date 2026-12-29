import { z } from "zod";

/**
 * What an access key lets an AI agent do through MCP, by area and action. The person grants each
 * one; an agent only sees the tools its key allows.
 */
export const MCP_SCOPE_AREAS = ["projects", "flashcards", "quizzes", "study"] as const;
export const MCP_SCOPE_ACTIONS = ["read", "write", "delete"] as const;

export const MCP_SCOPES = [
  "projects:read",
  "projects:write",
  "projects:delete",
  "flashcards:read",
  "flashcards:write",
  "flashcards:delete",
  "quizzes:read",
  "quizzes:write",
  "quizzes:delete",
  "study:read",
  "study:write",
] as const;

export const mcpScopeSchema = z.enum(MCP_SCOPES);
export const MCP_TOKEN_NAME_MAX_LENGTH = 60;
export const MCP_TOKENS_PER_USER = 20;
export const MCP_TOKEN_EXPIRATIONS = [7, 30, 90, 365] as const;
/** Every key starts with this, so a leaked one is recognizable (and searchable by scanners). */
export const MCP_TOKEN_PREFIX = "lzl_mcp_";

export const mcpTokenIdSchema = z.uuid();
const nameSchema = z
  .string()
  .trim()
  .min(1, "Informe um nome para a chave.")
  .max(MCP_TOKEN_NAME_MAX_LENGTH, "O nome deve ter no máximo 60 caracteres.")
  .transform((name) => name.replace(/\s+/g, " "));
const scopesSchema = z
  .array(mcpScopeSchema)
  .min(1, "Escolha ao menos uma permissão.")
  .max(MCP_SCOPES.length)
  .transform((scopes) => MCP_SCOPES.filter((scope) => scopes.includes(scope)));

export const createMcpTokenSchema = z
  .object({
    name: nameSchema,
    scopes: scopesSchema,
    /** Days until the key stops working, or null for a key that lasts until revoked. */
    expiresInDays: z.union(MCP_TOKEN_EXPIRATIONS.map((days) => z.literal(days))).nullable(),
  })
  .strict();

export const updateMcpTokenSchema = z
  .object({ name: nameSchema.optional(), scopes: scopesSchema.optional() })
  .strict()
  .refine(({ name, scopes }) => name !== undefined || scopes !== undefined, {
    message: "Informe ao menos uma alteração.",
  });

export const mcpTokenSummarySchema = z.object({
  id: mcpTokenIdSchema,
  name: z.string(),
  /** The first characters of the key, to tell keys apart; the rest is never shown again. */
  prefix: z.string(),
  scopes: z.array(mcpScopeSchema),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  expiresAt: z.iso.datetime().nullable(),
});

export const mcpTokenListResponseSchema = z.object({
  items: z.array(mcpTokenSummarySchema),
  /** The address agents connect to. */
  serverUrl: z.string(),
});

/** The created key, with its secret: shown once, then only its hash is kept. */
export const createMcpTokenResponseSchema = z.object({
  token: mcpTokenSummarySchema,
  secret: z.string().startsWith(MCP_TOKEN_PREFIX),
});

export type McpScope = z.infer<typeof mcpScopeSchema>;
export type McpScopeArea = (typeof MCP_SCOPE_AREAS)[number];
export type McpScopeAction = (typeof MCP_SCOPE_ACTIONS)[number];
export type CreateMcpTokenInput = z.infer<typeof createMcpTokenSchema>;
export type UpdateMcpTokenInput = z.infer<typeof updateMcpTokenSchema>;
export type McpTokenSummary = z.infer<typeof mcpTokenSummarySchema>;
export type McpTokenListResponse = z.infer<typeof mcpTokenListResponseSchema>;
export type CreateMcpTokenResponse = z.infer<typeof createMcpTokenResponseSchema>;
