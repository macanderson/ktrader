import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    // The memory test collects garbage before it measures.
    execArgv: ["--expose-gc"],
  },
})
