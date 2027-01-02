import { config, deterministicApp } from "@ktrader/eslint-config/library"

/**
 * Time and randomness are passed in everywhere, so that every test runs on a
 * clock of its own. Only the places that start a process read the real ones.
 * The helpers of the tests are test code, like the files named `.test.ts`.
 *
 * @type {import("eslint").Linter.Config[]}
 */
export default [
  ...config,
  ...deterministicApp.map((rules) => ({
    ...rules,
    ignores: [
      ...(rules.ignores ?? []),
      "src/main.ts",
      "src/fast/main.ts",
      "src/cli/**",
      "src/testing/**",
    ],
  })),
]
