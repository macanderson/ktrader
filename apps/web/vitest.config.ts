import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
  // Next.js keeps JSX for its own compiler, so the tests have to turn it into code themselves.
  oxc: { jsx: { runtime: "automatic" } },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)).replace(/\/$/, ""),
      // Next.js answers this import itself. Outside it the package always throws.
      "server-only": fileURLToPath(
        new URL("server/testing/server-only.ts", import.meta.url)
      ),
    },
  },
})
