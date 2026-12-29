import type { McpScope } from "@lazuli/shared";
import { z } from "zod";

/**
 * The Model Context Protocol over Streamable HTTP, stateless: each POST carries one JSON-RPC
 * message (or a batch, for clients of the 2025-03-26 revision) and is answered with JSON. The
 * server offers tools only; it never starts a stream, so GET is refused.
 */

export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const MCP_SERVER_INFO = { name: "lazuli", title: "Lazúli", version: "1.0.0" };

export const MCP_INSTRUCTIONS = `Lazúli is a study app. The person's material is organized in projects; flashcards and quiz questions live in collections, which may belong to a project.

- Text fields take plain text; line breaks become paragraphs. Content written in the app may be rich (lists, images); tools return it as plain text, and replacing a field replaces it with plain text.
- Ids are UUIDs. List tools are paginated: pass "page" to read further.
- Prefer archiving (update with "archived": true) over deleting: deleting cannot be undone and removes the study history of what is deleted.
- Before deleting anything, confirm with the person.
- The person's daily study goal ("meta") is a number of practices per day: a flashcard practice or a quiz, counted when it ends or at its 20th answer.`;

export type JsonRpcId = string | number | null;
type JsonRpcResponse =
  | { jsonrpc: "2.0"; id: JsonRpcId; result: unknown }
  | { jsonrpc: "2.0"; id: JsonRpcId; error: { code: number; message: string; data?: unknown } };

export const JSON_RPC = {
  parseError: -32700,
  invalidRequest: -32600,
  methodNotFound: -32601,
  invalidParams: -32602,
  internalError: -32603,
} as const;

/** A refusal the agent should read and act on (not found, a limit, a missing permission). */
export class McpToolError extends Error {}

export type McpToolAnnotations = {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
};

export type McpTool<Context> = {
  name: string;
  title: string;
  description: string;
  scope: McpScope;
  input: z.ZodObject;
  annotations: McpToolAnnotations;
  run: (args: never, context: Context) => Promise<unknown>;
};

/** Declares a tool with its arguments typed from its input schema. */
export const defineTool = <Context, Input extends z.ZodObject>(tool: {
  name: string;
  title: string;
  description: string;
  scope: McpScope;
  input: Input;
  annotations: McpToolAnnotations;
  run: (args: z.output<Input>, context: Context) => Promise<unknown>;
}): McpTool<Context> => tool as McpTool<Context>;

const inputSchemaCache = new WeakMap<z.ZodObject, Record<string, unknown>>();

const jsonSchemaOf = (schema: z.ZodObject) => {
  let cached = inputSchemaCache.get(schema);
  if (!cached) {
    const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, {
      io: "input",
      unrepresentable: "any",
    }) as Record<string, unknown>;
    cached = rest;
    inputSchemaCache.set(schema, cached);
  }
  return cached;
};

export const describeTool = <Context>(tool: McpTool<Context>) => ({
  name: tool.name,
  title: tool.title,
  description: tool.description,
  inputSchema: jsonSchemaOf(tool.input),
  annotations: { title: tool.title, openWorldHint: false, ...tool.annotations },
});

const toolResult = (value: unknown, isError = false) => {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return {
    content: [{ type: "text", text }],
    ...(value && typeof value === "object" && !Array.isArray(value) && !isError
      ? { structuredContent: value }
      : {}),
    ...(isError && { isError: true }),
  };
};

const success = (id: JsonRpcId, result: unknown): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id,
  result,
});
const failure = (id: JsonRpcId, code: number, message: string): JsonRpcResponse => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

const requestSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});

export type McpLogger = {
  error: (context: Record<string, unknown>, message: string) => void;
  info: (context: Record<string, unknown>, message: string) => void;
};

export type McpDispatch<Context> = {
  tools: McpTool<Context>[];
  allowed: (scope: McpScope) => boolean;
  context: Context;
  log: McpLogger;
};

/**
 * One JSON-RPC message: the response to send, or null for a notification or a response from the
 * client (both are acknowledged with 202 and no body).
 */
export const handleMcpMessage = async <Context>(
  message: unknown,
  { allowed, context, log, tools }: McpDispatch<Context>,
): Promise<JsonRpcResponse | null> => {
  const parsed = requestSchema.safeParse(message);
  if (!parsed.success) {
    // A client's answer to a request of ours, which this server never sends: nothing to do.
    if (message && typeof message === "object" && ("result" in message || "error" in message))
      return null;
    const id = (message as { id?: unknown } | null)?.id;
    return failure(
      typeof id === "string" || typeof id === "number" ? id : null,
      JSON_RPC.invalidRequest,
      "Invalid JSON-RPC request.",
    );
  }
  const { id, method, params = {} } = parsed.data;
  if (id === undefined) return null;

  switch (method) {
    case "initialize": {
      const requested = params.protocolVersion;
      const protocolVersion =
        typeof requested === "string" && MCP_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : MCP_PROTOCOL_VERSIONS[0];
      return success(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: MCP_SERVER_INFO,
        instructions: MCP_INSTRUCTIONS,
      });
    }
    case "ping":
      return success(id, {});
    case "tools/list":
      return success(id, {
        tools: tools.filter((tool) => allowed(tool.scope)).map(describeTool),
      });
    case "tools/call": {
      const name = params.name;
      const tool = typeof name === "string" ? tools.find((item) => item.name === name) : undefined;
      if (!tool) return failure(id, JSON_RPC.invalidParams, `Unknown tool: ${String(name)}`);
      if (!allowed(tool.scope))
        return success(
          id,
          toolResult(
            `This access key does not have the "${tool.scope}" permission. The person can grant it in Lazúli, under Configurações > Agentes de IA.`,
            true,
          ),
        );
      const args = tool.input.safeParse(params.arguments ?? {});
      if (!args.success)
        return success(id, toolResult(`Invalid arguments:\n${z.prettifyError(args.error)}`, true));
      try {
        const value = await tool.run(args.data as never, context);
        log.info({ tool: tool.name }, "mcp tool called");
        return success(id, toolResult(value));
      } catch (error) {
        if (error instanceof McpToolError) return success(id, toolResult(error.message, true));
        log.error({ err: error, tool: tool.name }, "mcp tool failed");
        return success(id, toolResult("The operation failed. Try again later.", true));
      }
    }
    default:
      return failure(id, JSON_RPC.methodNotFound, `Method not found: ${method}`);
  }
};
