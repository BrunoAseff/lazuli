import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import { defineConfig, loadEnv } from "vite";

import { blockNoteIcons, editorIconModule } from "./vite/blocknote-icons.ts";
import { securityHeaders } from "./vite/security-headers.ts";

/** Variables set by the build host win over .env, as Vite itself does. */
const pickViteEnv = (env: NodeJS.ProcessEnv) =>
  Object.fromEntries(
    Object.entries(env).filter(
      (entry): entry is [string, string] => entry[0].startsWith("VITE_") && entry[1] !== undefined,
    ),
  );

const envDir = fileURLToPath(new URL("../../", import.meta.url));

export default defineConfig(({ mode }) => ({
  envDir,
  plugins: [
    react(),
    tailwindcss(),
    blockNoteIcons(),
    securityHeaders({ ...loadEnv(mode, envDir, "VITE_"), ...pickViteEnv(process.env) }),
  ],
  // BlockNote is pre-bundled in development: its icons are swapped there too.
  optimizeDeps: {
    rolldownOptions: { external: [editorIconModule], plugins: [blockNoteIcons()] },
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      // BlockNote's shadcn controls import lucide-react: they join the product icon family.
      "lucide-react": fileURLToPath(new URL("./src/components/icons.tsx", import.meta.url)),
    },
  },
  server: {
    host: "0.0.0.0",
    port: Number(process.env.WEBSITE_PORT ?? 3000),
  },
}));
