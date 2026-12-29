import tseslint from "typescript-eslint"

import { config as baseConfig } from "./base.js"
import { importsLater } from "./boundaries.js"

/**
 * ESLint configuration for the isomorphic TypeScript packages (no React, no DOM).
 * Adds the full type-checked rule set: these packages turn untyped wire data into
 * numbers that drive trading signals, so `any` must never leak through them.
 *
 * @type {import("eslint").Linter.Config[]}
 */
export const config = tseslint.config(...baseConfig, {
  files: ["**/*.ts"],
  extends: [...tseslint.configs.recommendedTypeCheckedOnly],
  rules: {
    "@typescript-eslint/no-unnecessary-condition": "error",
    "@typescript-eslint/prefer-readonly": "error",
    "@typescript-eslint/restrict-template-expressions": [
      "error",
      { allowNumber: true, allowBoolean: true },
    ],
    "no-console": "error",
  },
})

/**
 * Extra rules for code that must be deterministic: the same inputs always give
 * the same outputs, in the browser worker, on the server and in a backtest.
 * Time and randomness are passed in as arguments, never read from the runtime.
 *
 * @type {import("eslint").Linter.Config[]}
 */
export const deterministic = [
  {
    files: ["src/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "Date",
          property: "now",
          message:
            "Pass the current time in as an argument (epoch milliseconds).",
        },
        {
          object: "Math",
          property: "random",
          message: "Pass a seeded random source in as an argument.",
        },
        {
          object: "performance",
          property: "now",
          message: "Pass the current time in as an argument.",
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...importsLater(),
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message:
            "Pass the current time in as an argument instead of reading the clock.",
        },
      ],
    },
  },
]
