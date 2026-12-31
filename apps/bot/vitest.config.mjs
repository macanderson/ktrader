import { fileURLToPath, URL } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    setupFiles: [
      fileURLToPath(
        new URL("../../scripts/tests-stay-here.mjs", import.meta.url)
      ),
    ],
    // The mock exchange is a real server on this computer, and other work shares the machine.
    testTimeout: 60_000,
  },
})
