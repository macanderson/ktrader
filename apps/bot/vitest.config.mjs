import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    // The mock exchange is a real server on this computer, and other work shares the machine.
    testTimeout: 60_000,
  },
})
