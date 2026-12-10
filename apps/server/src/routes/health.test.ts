import { afterAll, describe, expect, it } from "vitest";

import { APP_NAME } from "@lazuli/shared";

import { buildApp } from "../app.ts";
import type { ServerEnv } from "../config.ts";

const testEnv: ServerEnv = {
  ANALYTICS_ENABLED: false,
  AI_GENERATION_TIMEOUT_MS: 45_000,
  AI_MODEL: "gpt-6-luna",
  AI_REAL_CALLS_ENABLED: false,
  BILLING_ENABLED: false,
  BILLING_PAYMENT_GRACE_DAYS: 3,
  COMMERCIAL_LIMITS_ENFORCED: false,
  AUTH_EMAIL_FROM: "Lazúli <onboarding@resend.dev>",
  BETTER_AUTH_SECRET: "test-secret-with-at-least-thirty-two-characters",
  BETTER_AUTH_URL: "http://localhost:3001",
  DATABASE_URL: "postgresql://postgres:postgres@localhost:55432/lazuli_test",
  LOG_LEVEL: "fatal",
  LOG_PRETTY: false,
  NODE_ENV: "test",
  POSTHOG_HOST: "https://eu.i.posthog.com",
  RESEND_API_KEY: "re_test",
  S3_ACCESS_KEY_ID: "lazuli",
  S3_BUCKET: "lazuli-assets",
  S3_CREATE_BUCKET_IF_MISSING: true,
  S3_ENDPOINT: "http://localhost:59000",
  S3_FORCE_PATH_STYLE: true,
  S3_REGION: "us-east-1",
  S3_SECRET_ACCESS_KEY: "lazuli-local-secret",
  SERVER_HOST: "127.0.0.1",
  SERVER_PORT: 3001,
  WEBSITE_URL: "http://localhost:3000",
};

const app = buildApp(testEnv);

afterAll(async () => {
  await app.close();
});

describe("healthRoutes", () => {
  it("identifies the API and reports availability", async () => {
    const response = await app.inject({
      method: "GET",
      url: "/api/health",
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      appName: APP_NAME,
      status: "ok",
      timestamp: expect.any(String),
    });
  });

  it("allows the HTTP methods used by authenticated project mutations", async () => {
    const response = await app.inject({
      headers: {
        "access-control-request-method": "PUT",
        origin: testEnv.WEBSITE_URL,
      },
      method: "OPTIONS",
      url: "/api/projects/project-id",
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBe(testEnv.WEBSITE_URL);
    expect(response.headers["access-control-allow-methods"]).toContain("PUT");
    expect(response.headers["access-control-allow-methods"]).toContain("PATCH");
    expect(response.headers["access-control-allow-methods"]).toContain("DELETE");
  });
  it("sends the baseline security headers on every response", async () => {
    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.headers["x-content-type-options"]).toBe("nosniff");
    expect(response.headers["referrer-policy"]).toBe("no-referrer");
    expect(response.headers["cache-control"]).toBe("no-store");
  });
});
