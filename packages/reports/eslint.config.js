import { config } from "@ktrader/eslint-config/library"

/** @type {import("eslint").Linter.Config[]} */
export default [
  ...config,
  // Written by `src/fonts/build.py`.
  { ignores: ["src/fonts/files.ts"] },
]
