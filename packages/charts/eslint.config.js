import { config } from "@ktrader/eslint-config/react-internal"

/** @type {import("eslint").Linter.Config[]} */
export default [
  ...config,
  // Written by `pnpm --filter @ktrader/charts embed`.
  { ignores: ["src/embed/script.ts"] },
]
