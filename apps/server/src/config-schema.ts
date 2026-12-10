import { z } from "zod";

const booleanEnvironmentValue = (defaultValue: boolean) =>
  z
    .enum(["true", "false"])
    .default(String(defaultValue) as "true" | "false")
    .transform((value) => value === "true");

const optionalNonEmptyEnvironmentValue = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z.string().min(1).optional(),
);

/**
 * The request header the hosting edge fills with the visitor's address (Railway: x-real-ip). The
 * API reads the client address only from there: it never trusts X-Forwarded-For, which a client
 * can write and which Fastify no longer accepts as a hop count.
 */
const clientIpHeaderEnvironmentValue = z.preprocess(
  (value) => (value === "" ? undefined : value),
  z
    .string()
    .regex(/^[a-z0-9-]+$/, "CLIENT_IP_HEADER must be a lowercase header name, e.g. x-real-ip")
    .optional(),
);

/** The placeholders in .env.example: fine on a laptop, never in production. */
const EXAMPLE_SECRET = "replace-with-at-least-32-random-characters";
const LOCAL_S3_KEY = "lazuli";
const LOCAL_S3_SECRET = "lazuli-local-secret";

const serverEnvSchema = z
  .object({
    AI_GENERATION_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(120_000).default(45_000),
    AI_MODEL: z.literal("gpt-6-luna").default("gpt-6-luna"),
    AI_REAL_CALLS_ENABLED: booleanEnvironmentValue(false),
    BILLING_ENABLED: booleanEnvironmentValue(false),
    BILLING_PAYMENT_GRACE_DAYS: z.coerce.number().int().min(0).max(30).default(3),
    COMMERCIAL_LIMITS_ENFORCED: booleanEnvironmentValue(false),
    AUTH_EMAIL_FROM: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url(),
    DATABASE_URL: z.url(),
    GOOGLE_CLIENT_ID: optionalNonEmptyEnvironmentValue,
    GOOGLE_CLIENT_SECRET: optionalNonEmptyEnvironmentValue,
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
    // Pretty logs need a dev dependency: on unless production, where they are JSON.
    LOG_PRETTY: z
      .enum(["true", "false"])
      .optional()
      .transform((value) => value && value === "true"),
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    OPENAI_API_KEY: optionalNonEmptyEnvironmentValue,
    ANALYTICS_ENABLED: booleanEnvironmentValue(false),
    POSTHOG_API_KEY: optionalNonEmptyEnvironmentValue,
    POSTHOG_HOST: z.url().default("https://eu.i.posthog.com"),
    RESEND_API_KEY: z.string().min(1),
    S3_ACCESS_KEY_ID: z.string().min(1).default(LOCAL_S3_KEY),
    S3_BUCKET: z.string().min(1).default("lazuli-assets"),
    S3_CREATE_BUCKET_IF_MISSING: booleanEnvironmentValue(true),
    S3_ENDPOINT: z.url().default("http://localhost:59000"),
    S3_FORCE_PATH_STYLE: booleanEnvironmentValue(true),
    S3_REGION: z.string().min(1).default("us-east-1"),
    S3_SECRET_ACCESS_KEY: z.string().min(1).default(LOCAL_S3_SECRET),
    SERVER_HOST: z.string().default("0.0.0.0"),
    PORT: z.coerce.number().int().positive().optional(),
    SERVER_PORT: z.coerce.number().int().positive().default(3001),
    CLIENT_IP_HEADER: clientIpHeaderEnvironmentValue,
    WEBSITE_URL: z.url(),
    STRIPE_ESSENTIAL_PRICE_ID: optionalNonEmptyEnvironmentValue,
    STRIPE_SECRET_KEY: optionalNonEmptyEnvironmentValue,
    STRIPE_SPECIALIST_PRICE_ID: optionalNonEmptyEnvironmentValue,
    STRIPE_WEBHOOK_SECRET: optionalNonEmptyEnvironmentValue,
  })
  .superRefine((env, context) => {
    if (env.NODE_ENV === "production") {
      const require = (ok: boolean, path: string, message: string) => {
        if (!ok) context.addIssue({ code: "custom", message, path: [path] });
      };
      require(env.BETTER_AUTH_URL.startsWith(
        "https://",
      ), "BETTER_AUTH_URL", "BETTER_AUTH_URL must use https in production (cookies lose Secure over http)");
      require(env.WEBSITE_URL.startsWith(
        "https://",
      ), "WEBSITE_URL", "WEBSITE_URL must use https in production");
      require(env.BETTER_AUTH_SECRET !==
        EXAMPLE_SECRET, "BETTER_AUTH_SECRET", "BETTER_AUTH_SECRET is still the .env.example placeholder");
      require(env.S3_ACCESS_KEY_ID !== LOCAL_S3_KEY &&
        env.S3_SECRET_ACCESS_KEY !==
          LOCAL_S3_SECRET, "S3_SECRET_ACCESS_KEY", "S3 credentials are the local defaults; set the production ones");
      require(Boolean(
        env.CLIENT_IP_HEADER,
      ), "CLIENT_IP_HEADER", "CLIENT_IP_HEADER is required in production (Railway: x-real-ip), or every visitor shares one rate limit");
    }
    if (env.AI_REAL_CALLS_ENABLED && !env.OPENAI_API_KEY)
      context.addIssue({
        code: "custom",
        message: "OPENAI_API_KEY is required when AI_REAL_CALLS_ENABLED=true",
        path: ["OPENAI_API_KEY"],
      });
    if (env.ANALYTICS_ENABLED && !env.POSTHOG_API_KEY)
      context.addIssue({
        code: "custom",
        message: "POSTHOG_API_KEY is required when ANALYTICS_ENABLED=true",
        path: ["POSTHOG_API_KEY"],
      });
    if (Boolean(env.GOOGLE_CLIENT_ID) !== Boolean(env.GOOGLE_CLIENT_SECRET))
      context.addIssue({
        code: "custom",
        message: "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured together",
        path: [env.GOOGLE_CLIENT_ID ? "GOOGLE_CLIENT_SECRET" : "GOOGLE_CLIENT_ID"],
      });
    if (env.BILLING_ENABLED)
      for (const key of [
        "STRIPE_ESSENTIAL_PRICE_ID",
        "STRIPE_SECRET_KEY",
        "STRIPE_SPECIALIST_PRICE_ID",
        "STRIPE_WEBHOOK_SECRET",
      ] as const)
        if (!env[key])
          context.addIssue({
            code: "custom",
            message: `${key} is required when BILLING_ENABLED=true`,
            path: [key],
          });
  });

export type ServerEnv = Omit<z.infer<typeof serverEnvSchema>, "LOG_PRETTY"> & {
  LOG_PRETTY: boolean;
};

export const parseServerEnv = (environment: NodeJS.ProcessEnv): ServerEnv => {
  const env = serverEnvSchema.parse(environment);
  return { ...env, LOG_PRETTY: env.LOG_PRETTY ?? env.NODE_ENV !== "production" };
};

export const getServerPort = (environment: ServerEnv) =>
  environment.PORT ?? environment.SERVER_PORT;
