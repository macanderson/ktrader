import { config } from "@ktrader/eslint-config/library"

/** @type {import("eslint").Linter.Config[]} */
export default [
  ...config,
  {
    // Runs as it is, without a build.
    files: ["**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        fetch: "readonly",
        console: "readonly",
        setTimeout: "readonly",
      },
    },
    rules: { "no-console": "off" },
  },
]
