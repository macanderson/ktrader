#!/usr/bin/env node
/**
 * Runs the command line from a fresh checkout: Node reads the TypeScript itself, so nothing
 * has to be installed first. The hook only adds the file ending that our imports leave out.
 */
import { spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import { registerHooks } from "node:module"
import process from "node:process"
import { fileURLToPath, URL } from "node:url"

const { env } = process
if (
  (env.HTTPS_PROXY || env.https_proxy) &&
  env.NODE_USE_ENV_PROXY === undefined
) {
  // `fetch` goes through a proxy only when Node was started that way. A cloud session has
  // no other way out, and its proxy is what adds the saved token.
  const { status } = spawnSync(
    process.execPath,
    [fileURLToPath(import.meta.url), ...process.argv.slice(2)],
    {
      stdio: "inherit",
      env: { ...env, NODE_USE_ENV_PROXY: "1", NODE_NO_WARNINGS: "1" },
    }
  )
  process.exit(status ?? 1)
}

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith(".") && context.parentURL !== undefined) {
      const url = new URL(`${specifier}.ts`, context.parentURL)
      if (existsSync(url)) return next(url.href, context)
    }
    return next(specifier, context)
  },
})
await import("../src/main.ts")
