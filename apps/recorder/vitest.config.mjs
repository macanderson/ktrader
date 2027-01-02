import { fileURLToPath, URL } from "node:url"
import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    setupFiles: [
      fileURLToPath(
        new URL("../../scripts/tests-stay-here.mjs", import.meta.url)
      ),
    ],
    // The memory test collects garbage before it measures.
    execArgv: ["--expose-gc"],
  },
})
