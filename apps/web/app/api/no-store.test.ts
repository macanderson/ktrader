/**
 * A frontend passes /api on through Vercel, which keeps answers unless they say
 * `no-store`. So every place that makes one says it, or is listed here. What
 * `route` and `openRoute` send says it by itself: `server/http.test.ts`.
 */
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

import { STREAM_HEADERS } from "@ktrader/live/sse"
import { expect, it } from "vitest"

const WEB = path.resolve(import.meta.dirname, "..", "..")

/** Answers that may be kept, and why. */
const KEPT: Record<string, string> = {
  "app/api/backtest/shards/[dataset]/[shard]/route.ts":
    "A shard never changes under its name, and only the browser of the owner keeps it.",
}

/** Made without the words, because `route` adds them. */
const ROUTE_ADDS = /\bnew Response\(null, \{ status: 20[24] \}\)/g

const MAKES = /\bnew Response\(|\bResponse\.(?:json|redirect)\(/

it("is said by everything that makes an answer under /api", async () => {
  const files = (
    await Promise.all(
      ["app/api", "lib", "server"].map(async (folder) =>
        (await readdir(path.join(WEB, folder), { recursive: true })).map(
          (file) => path.join(folder, file)
        )
      )
    )
  )
    .flat()
    .filter((file) => file.endsWith(".ts") && !/\.test\.|testing/.test(file))
  const makers: string[] = []
  for (const file of files) {
    const source = (await readFile(path.join(WEB, file), "utf8")).replace(
      ROUTE_ADDS,
      ""
    )
    if (!MAKES.test(source)) continue
    makers.push(file)
    if (KEPT[file] !== undefined) continue
    expect(source, file).toMatch(/no-store|\bSTREAM_HEADERS\b/)
    // Not one answer without headers next to others that have them.
    for (const [made] of source.matchAll(
      /\bnew Response\((?:[^()]|\([^()]*\))*\)/g
    ))
      expect(made, file).toMatch(/headers|HEADERS/)
  }
  expect(makers.length).toBeGreaterThanOrEqual(8)
  for (const file of Object.keys(KEPT)) expect(makers).toContain(file)
})

it("is said by the live stream", () => {
  expect(STREAM_HEADERS["Cache-Control"]).toContain("no-store")
})
