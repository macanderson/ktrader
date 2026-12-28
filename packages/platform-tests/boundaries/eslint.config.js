/**
 * The import rules for the whole repository, in one run from its root. The settings of
 * each workspace stay about that workspace. This is `pnpm run boundaries`, and the lint
 * task of this package runs it. `--no-inline-config` in that script means that a comment
 * in a file cannot switch these rules off.
 */
import tseslint from "typescript-eslint"

import { boundaries } from "./rule.js"

/** @type {import("eslint").Linter.Config[]} */
export default [
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/.turbo/**",
      "**/dist/**",
      "**/out/**",
      "**/coverage/**",
      "**/next-env.d.ts",
    ],
  },
  {
    files: ["{apps,packages}/**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
    languageOptions: {
      // Only the syntax: no types are needed, so this takes seconds.
      parser: /** @type {import("eslint").Linter.Parser} */ (tseslint.parser),
    },
    // The files' own comments are about other rules, which are not loaded here.
    linterOptions: { reportUnusedDisableDirectives: "off" },
    plugins: { ktrader: { rules: { boundaries } } },
    rules: { "ktrader/boundaries": "error" },
  },
]
