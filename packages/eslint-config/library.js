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
 * Time and randomness are passed in as arguments, never read from the runtime,
 * and the network, the DOM and the environment are not used at all.
 * `library.test.js` holds each form that is refused.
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
      "no-restricted-globals": [
        "error",
        ...[
          "fetch",
          "WebSocket",
          "XMLHttpRequest",
          "process",
          "window",
          "document",
          "localStorage",
        ].map((name) => ({
          name,
          message:
            "Pass in what is needed: no network, no DOM and no environment here.",
        })),
        ...["crypto", "setTimeout", "setInterval"].map((name) => ({
          name,
          message: "Pass the time and a seeded random source in as arguments.",
        })),
      ],
      "no-restricted-syntax": [
        "error",
        ...importsLater(),
        {
          // `Date()` without `new` gives the time now, whatever it is given.
          selector:
            "NewExpression[callee.name='Date'][arguments.length=0], CallExpression[callee.name='Date']",
          message:
            "Pass the current time in as an argument instead of reading the clock.",
        },
      ],
    },
  },
]

/**
 * `deterministic` for an app, which is a process of its own: it talks to the
 * network and reads its environment. Its time and randomness are still passed in.
 *
 * @type {import("eslint").Linter.Config[]}
 */
export const deterministicApp = deterministic.map((block) => ({
  ...block,
  rules: { ...block.rules, "no-restricted-globals": "off" },
}))
