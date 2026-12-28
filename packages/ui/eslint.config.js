import { config } from "@ktrader/eslint-config/react-internal"

/** @type {import("eslint").Linter.Config[]} */
export default [
  ...config,
  {
    // src/components holds the primitives written by the shadcn CLI. They stay
    // as close to the registry as possible so `shadcn add --diff` remains
    // readable, which means style-only rules are relaxed for them. Components
    // written for this project live in src/kit and get the full rule set.
    files: ["src/components/**/*.tsx"],
    rules: {
      "@typescript-eslint/consistent-type-imports": "off",
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
]
