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
/** Seeing everything and changing nothing: what a key or an app starts with. */
export const MCP_READ_SCOPES = MCP_SCOPES.filter((scope) => scope.endsWith(":read"));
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
  /** The app connected through OAuth, or null for a key the person created and pasted. */
  client: z.object({ name: z.string() }).nullable(),
  /** The first characters of the key, to tell keys apart; the rest is never shown again. */
  prefix: z.string(),
  scopes: z.array(mcpScopeSchema),
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().nullable(),
  /** When it stops working; a connection through OAuth renews it each time the app is used. */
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

/** Splits an OAuth scope string into the scopes it names that exist, in a fixed order. */
export const parseMcpScopeString = (value: string | undefined | null) => {
  const named = new Set((value ?? "").split(/\s+/).filter(Boolean));
  return MCP_SCOPES.filter((scope) => named.has(scope));
};

/** What an app sends to /oauth/authorize, checked again when the person approves. */
export const mcpOauthAuthorizationRequestSchema = z.object({
  client_id: z.string().min(1).max(200),
  redirect_uri: z.string().min(1).max(2_000),
  response_type: z.literal("code"),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/, "A PKCE code challenge is required."),
  code_challenge_method: z.literal("S256"),
  state: z.string().max(2_000).optional(),
  scope: z.string().max(2_000).optional(),
  resource: z.string().max(2_000).optional(),
});

export const mcpOauthAuthorizationInfoSchema = z.object({
  client: z.object({ id: z.string(), name: z.string(), redirectHost: z.string() }),
  /** What the app asked for; read-only access when it asked for nothing known. */
  requestedScopes: z.array(mcpScopeSchema),
});

export const decideMcpOauthAuthorizationSchema = z
  .object({
    request: mcpOauthAuthorizationRequestSchema,
    approved: z.boolean(),
    scopes: scopesSchema.optional(),
  })
  .strict()
  .refine(({ approved, scopes }) => !approved || scopes !== undefined, {
    message: "Escolha ao menos uma permissão.",
  });

export const mcpOauthDecisionResponseSchema = z.object({ redirectTo: z.string() });

export type McpScope = z.infer<typeof mcpScopeSchema>;
export type McpScopeArea = (typeof MCP_SCOPE_AREAS)[number];
export type McpScopeAction = (typeof MCP_SCOPE_ACTIONS)[number];
export type CreateMcpTokenInput = z.infer<typeof createMcpTokenSchema>;
export type UpdateMcpTokenInput = z.infer<typeof updateMcpTokenSchema>;
export type McpTokenSummary = z.infer<typeof mcpTokenSummarySchema>;
export type McpTokenListResponse = z.infer<typeof mcpTokenListResponseSchema>;
export type CreateMcpTokenResponse = z.infer<typeof createMcpTokenResponseSchema>;
export type McpOauthAuthorizationRequest = z.infer<typeof mcpOauthAuthorizationRequestSchema>;
export type McpOauthAuthorizationInfo = z.infer<typeof mcpOauthAuthorizationInfoSchema>;
export type DecideMcpOauthAuthorizationInput = z.infer<typeof decideMcpOauthAuthorizationSchema>;
