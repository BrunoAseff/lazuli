import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin } from "vite";

const origin = (url: string | undefined) => {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

/**
 * The site's `_headers` (served by the static host), written at build time so the
 * Content-Security-Policy names the real API and analytics origins of that build (VITE_API_URL,
 * VITE_POSTHOG_HOST) and the hash of each inline script in index.html (the theme script that runs
 * before paint). Scripts may then come only from the site itself, that analytics host and those
 * hashes; requests only to the site, the API and analytics.
 */
export const securityHeaders = (env: Record<string, string>): Plugin => {
  let outDir = "dist";
  return {
    name: "lazuli-security-headers",
    apply: "build",
    configResolved(config) {
      outDir = join(config.root, config.build.outDir);
    },
    // After the build wrote index.html: its inline scripts are hashed as they were shipped.
    closeBundle() {
      const html = readFileSync(join(outDir, "index.html"), "utf8");
      const inlineScriptHashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
        ([, body]) => `'sha256-${createHash("sha256").update(body!).digest("base64")}'`,
      );
      const api = origin(env.VITE_API_URL);
      if (!api) throw new Error("VITE_API_URL must be set to build the Content-Security-Policy");
      const analytics = env.VITE_ANALYTICS_ENABLED === "true" ? origin(env.VITE_POSTHOG_HOST) : "";
      const sources = (...items: Array<string | undefined>) => items.filter(Boolean).join(" ");
      const policy = [
        "default-src 'self'",
        `script-src ${sources("'self'", ...inlineScriptHashes, analytics)}`,
        // React and the editor set style attributes; styles cannot run code.
        "style-src 'self' 'unsafe-inline'",
        // Images: the app's own, asset blobs, and an external image shown until the editor imports it.
        "img-src 'self' data: blob: https:",
        "font-src 'self' data:",
        `connect-src ${sources("'self'", api, analytics)}`,
        "worker-src 'self' blob:",
        "base-uri 'self'",
        "object-src 'none'",
        "frame-ancestors 'none'",
        "form-action 'self'",
      ].join("; ");
      writeFileSync(
        join(outDir, "_headers"),
        `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), geolocation=(), microphone=()
  X-Frame-Options: DENY
  Strict-Transport-Security: max-age=31536000
  Content-Security-Policy: ${policy}
`,
      );
    },
  };
};
