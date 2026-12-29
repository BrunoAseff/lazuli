import { defineConfig } from "vite-plus";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./apps/website/src", import.meta.url)),
      "lucide-react": fileURLToPath(
        new URL("./apps/website/src/components/icons.tsx", import.meta.url),
      ),
      "react-icons/ri": fileURLToPath(
        new URL("./apps/website/src/components/editor-icons.tsx", import.meta.url),
      ),
    },
  },
  staged: {
    "*": "vp check --fix",
  },
  lint: { options: { typeAware: true, typeCheck: true } },
  test: {
    // Node 25+ ships its own global localStorage, undefined without --localstorage-file, and it
    // shadows jsdom's in browser-environment tests. Workers use jsdom's, as browsers do.
    execArgv: ["--no-experimental-webstorage"],
    exclude: ["**/dist/**", "**/node_modules/**"],
    include: [
      "apps/**/src/**/*.{test,spec}.?(c|m)[jt]s?(x)",
      "packages/**/src/**/*.{test,spec}.?(c|m)[jt]s?(x)",
    ],
  },
});
