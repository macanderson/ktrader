/**
 * The web app never places an order. Only the bot does, through an
 * `OrderGateway`. This reads every source file of the web app and fails when
 * one of them reaches for a gateway or for the bot's own code.
 */
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

import { describe, expect, it } from "vitest"

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..")
const SKIPPED = new Set([
  "node_modules",
  ".next",
  ".turbo",
  "test-results",
  "playwright-report",
])
const SOURCE = /\.(ts|tsx|js|jsx|mjs|cjs)$/

async function sourcesIn(folder: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name)
    if (entry.isDirectory()) {
      if (!SKIPPED.has(entry.name)) found.push(...(await sourcesIn(full)))
    } else if (SOURCE.test(entry.name)) found.push(full)
  }
  return found
}

/** Every module a file names: `from "…"`, `import("…")`, `require("…")`, `new URL("…", import.meta.url)`. */
const specifiersOf = (source: string): string[] =>
  [
    ...source.matchAll(
      /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*|\bnew URL\(\s*)(["'`])([^"'`\n]+)\1/g
    ),
  ].map((match) => match[2] ?? "")

/** Where the bot's own code is. */
const BOT = path.resolve(ROOT, "..", "bot")

/** A module that can place an order, or that belongs to the bot. `file` is the one that names it. */
function isForbidden(specifier: string, file: string): boolean {
  if (/gateway/i.test(specifier)) return true
  if (specifier === "bot" || specifier.startsWith("bot/")) return true
  if (!specifier.startsWith(".")) return /(^|\/)apps\/bot(\/|$)/.test(specifier)
  const target = path.resolve(path.dirname(file), specifier)
  return target === BOT || target.startsWith(BOT + path.sep)
}

/** The names of the gateways. No file of the web app has a reason to say them. */
const NAMES = ["Order", "Kalshi", "Paper"].map((kind) => `${kind}Gateway`)

/** What is wrong with a file, one line each. */
function problemsOf(source: string, file: string): string[] {
  return [
    ...specifiersOf(source)
      .filter((specifier) => isForbidden(specifier, file))
      .map((specifier) => `imports "${specifier}"`),
    ...NAMES.filter((name) => source.includes(name)).map(
      (name) => `names ${name}`
    ),
  ]
}

describe("the web app", () => {
  it("imports no order gateway and nothing of the bot", async () => {
    const files = await sourcesIn(ROOT)
    // Proof that the right folder is read: this file is in it.
    expect(files).toContain(import.meta.filename)
    expect(files.length).toBeGreaterThan(100)
    const problems: string[] = []
    for (const file of files) {
      if (file === import.meta.filename) continue
      for (const problem of problemsOf(await readFile(file, "utf8"), file))
        problems.push(`${path.relative(ROOT, file)} ${problem}`)
    }
    expect(problems).toEqual([])
  })

  it("does not depend on the bot or declare a way to it", async () => {
    const manifest = JSON.parse(
      await readFile(path.join(ROOT, "package.json"), "utf8")
    ) as Record<string, Record<string, string> | undefined>
    const names = [
      ...Object.keys(manifest.dependencies ?? {}),
      ...Object.keys(manifest.devDependencies ?? {}),
    ]
    expect(names).not.toContain("bot")
  })

  it.each([
    'import { KalshiGateway } from "@ktrader/kalshi/gateway"',
    'import type { Anything } from "@ktrader/kalshi/gateway"',
    'const { createPaperGateway } = await import("../../../../bot/src/paper")',
    'import { Trader } from "bot/src/trader"',
    'import { Trader } from "../../../../bot/src/trader"',
    'const trader = require("../../../../../apps/bot/src/trader")',
    "export function place(gateway: OrderGateway) {}",
  ])("would be caught: %s", (line) => {
    expect(problemsOf(line, import.meta.filename)).not.toEqual([])
  })

  it.each([
    'import { armBot } from "@ktrader/db"',
    'import { PATHS } from "../../bot/api"',
    'import { readBot } from "../api/bot/service"',
    'import { formatMarket } from "@ktrader/kalshi/tickers"',
  ])("is allowed: %s", (line) => {
    expect(problemsOf(line, import.meta.filename)).toEqual([])
  })
})
