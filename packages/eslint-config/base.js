import js from "@eslint/js"
import eslintConfigPrettier from "eslint-config-prettier"
import turboPlugin from "eslint-plugin-turbo"
import tseslint from "typescript-eslint"

import { boundaries } from "./boundaries.js"

/**
 * Shared ESLint configuration for every workspace.
 *
 * Type-aware: the rules that catch real bugs in streaming code (a promise nobody
 * awaits, an async function passed where a void callback is expected, a switch
 * that forgets a case) need type information, so the TypeScript project service
 * is on for all TypeScript files. ESLint runs with the package as its working
 * directory (`turbo run lint`), which is what `tsconfigRootDir` relies on. The
 * import rules of `boundaries.js` find the package's row the same way.
 *
 * @type {import("eslint").Linter.Config[]}
 */
export const config = tseslint.config(
  {
    ignores: [
      "dist/**",
      "**/.next/**",
      "out/**",
      "coverage/**",
      "next-env.d.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: process.cwd(),
      },
    },
    plugins: {
      turbo: turboPlugin,
    },
    rules: {
      "turbo/no-undeclared-env-vars": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },
  {
    // Plain JavaScript config files are not part of any tsconfig.
    files: ["**/*.{js,mjs,cjs}"],
    ...tseslint.configs.disableTypeChecked,
  },
  ...boundaries(),
  eslintConfigPrettier
)
