import pino from "pino";

import type { ServerEnv } from "./config.ts";

/**
 * An error as it may be logged: a failed query's error carries its parameters (emails, document
 * text, a session token) in its message and its `params`. Only the SQL stays; causes are walked so
 * a wrapped query error is cleaned too.
 */
export const serializeError = (error: unknown): unknown => {
  const serialized = pino.stdSerializers.err(error as Error) as unknown as Record<string, unknown>;
  const clean = (
    value: Record<string, unknown> | undefined,
  ): Record<string, unknown> | undefined => {
    if (!value || typeof value !== "object") return value;
    const { params: _params, cause, ...rest } = value;
    if (typeof rest.message === "string")
      rest.message = rest.message.replace(/\nparams: [\s\S]*$/, "\nparams: [redacted]");
    if (typeof rest.stack === "string")
      // Parameters may span lines (document text): everything up to the first stack frame goes.
      rest.stack = rest.stack.replace(/\nparams: [\s\S]*?(?=\n\s+at |$)/, "\nparams: [redacted]");
    return cause && typeof cause === "object"
      ? { ...rest, cause: clean(cause as Record<string, unknown>) }
      : rest;
  };
  return clean(serialized);
};

/** Fields that never reach a log line (emails are logged masked, see send-auth-email.ts). */
const redactedPaths = [
  "req.headers.cookie",
  "req.headers.authorization",
  "headers.cookie",
  "headers.authorization",
  "password",
  "*.password",
  "token",
  "*.token",
];

export const createLogger = (env: ServerEnv) =>
  pino({
    level: env.LOG_LEVEL,
    redact: { paths: redactedPaths, censor: "[redacted]" },
    serializers: { err: serializeError, error: serializeError },
    transport: env.LOG_PRETTY
      ? {
          target: "pino-pretty",
          options: {
            colorize: true,
            ignore: "pid,hostname",
            translateTime: "SYS:standard",
          },
        }
      : undefined,
  });

/**
 * One line per request with the route's pattern, never the URL: reset and verification links carry
 * their token in the path or query, and logs must not hold anything that opens an account.
 * (Fastify's own request logging is turned off for this reason.) Register as an onResponse hook.
 */
export const logRequest = async (
  request: {
    method: string;
    routeOptions: { url?: string };
    log: { info: (details: object, message: string) => void };
  },
  reply: { statusCode: number; elapsedTime: number },
) => {
  request.log.info(
    {
      method: request.method,
      route: request.routeOptions.url ?? "(sem rota)",
      statusCode: reply.statusCode,
      responseTime: Math.round(reply.elapsedTime),
    },
    "request completed",
  );
};
