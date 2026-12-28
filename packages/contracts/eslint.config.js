import { config, deterministic } from "@ktrader/eslint-config/library"

/** @type {import("eslint").Linter.Config[]} */
export default [...config, ...deterministic]
