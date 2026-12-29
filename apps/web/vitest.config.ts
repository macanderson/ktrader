import { fileURLToPath } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
  resolve: {
    alias: {
      // Next.js answers this import itself. Outside it the package always throws.
      "server-only": fileURLToPath(
        new URL("server/testing/server-only.ts", import.meta.url)
      ),
    },
  },
})
