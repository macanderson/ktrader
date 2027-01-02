/**
 * The paper bids can trade no real money, and no bot can be given them: the two programs share no
 * file that places an order or chooses a strategy.
 */
import { fileURLToPath } from "node:url"

import { KalshiRest } from "@ktrader/kalshi/rest"
import { build } from "esbuild"
import { expect, it } from "vitest"

/** Every source file that a program loads, now or later. */
async function filesOf(entry: string): Promise<string[]> {
  const { metafile } = await build({
    absWorkingDir: fileURLToPath(new URL("../..", import.meta.url)),
    entryPoints: [entry],
    bundle: true,
    splitting: true,
    outdir: "unused",
    write: false,
    metafile: true,
    platform: "node",
    format: "esm",
    external: ["pg-native"],
    logLevel: "silent",
  })
  return Object.keys(metafile.inputs)
}

it("loads nothing that places an order, runs a bot or reads a strategy", async () => {
  const files = await filesOf("src/paper-bid/main.ts")
  expect(files).toContain("src/paper-bid/runner.ts")
  expect(files.filter((file) => file.includes("kalshi/src/gateway"))).toEqual(
    []
  )
  expect(files.filter((file) => /^src\/(?!paper-bid\/)/.test(file))).toEqual([])
  expect(files.filter((file) => /packages\/(vault|db)\//.test(file))).toEqual(
    []
  )
})

it("is no part of the bots' process, so no bot can trade it", async () => {
  const files = await filesOf("src/process.ts")
  expect(files).toContain("src/trader.ts")
  expect(files.filter((file) => file.includes("paper-bid"))).toEqual([])
})

it("has a REST client that refuses to send an order", async () => {
  const rest = new KalshiRest({
    fetch: () => Promise.reject(new Error("It was sent.")),
  })
  await expect(
    rest.send({ method: "POST", path: "/portfolio/events/orders", body: {} })
  ).rejects.toThrow("Trading with real money is not allowed here.")
})
