import { BOT_REACTION } from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { describe, expect, it } from "vitest"

import { createPractice } from "./practice"
import { openRequest, settingsFor } from "./settings"
import { createBench } from "./store"
import type { Bench } from "./store"

const NOW = Date.UTC(2026, 11, 30)

/** @param wait Between two questions to the server. */
function page(
  wait = () => new Promise<void>((resolve) => setTimeout(resolve, 5))
) {
  const { setup, tools } = createPractice(() => NOW)
  const bench = createBench({ setup, ...tools, origin: () => "", wait })
  const [dataset] = setup.datasets
  const settings = dataset && settingsFor(dataset, [])
  if (!dataset || !settings) throw new Error("nothing to practice on")
  const made = openRequest(settings, dataset)
  if (!made.ok) throw new Error(made.problem.text)
  return { bench, request: made.request, account: made.account }
}

/** Waits for the page to be idle again. */
const ended = (bench: Bench): Promise<void> =>
  new Promise((resolve) => {
    const look = () => {
      if (bench.get().progress.phase !== "idle") return
      forget()
      resolve()
    }
    const forget = bench.subscribe(look)
  })

describe("the practice", () => {
  it("runs the first strategy on made-up contracts and counts the run", async () => {
    const { bench, request, account } = page()
    const done = ended(bench)
    void bench.start(request, account)
    await done
    const { outcome, note } = bench.get()
    expect(note).toBeNull()
    expect(outcome?.ticket.dataset.title).toMatch(/^Made-up/)
    expect(outcome?.result.all.trades).toBeGreaterThan(100)
    await Promise.resolve()
    const [dataset] = bench.get().setup.datasets
    expect(dataset?.tries).toBe(1)
    expect(dataset?.runs[0]?.end?.kind).toBe("result")
  })

  it("says how far the result can be trusted, a moment after the result", async () => {
    const { bench, request, account } = page()
    const done = ended(bench)
    void bench.start(request, account)
    await done
    // The result is there first, and the practice goes on to its checks.
    expect(bench.get().outcome?.checks).toBe("working")
    const checks = await new Promise<unknown>((resolve) => {
      const forget = bench.subscribe(() => {
        const now = bench.get().outcome?.checks
        if (now === "working" || now === undefined) return
        forget()
        resolve(now)
      })
    })
    const { outcome } = bench.get()
    expect(checks).not.toBeNull()
    expect(outcome?.checks).toMatchObject({
      real: outcome?.result.all,
      luck: { runs: 1_000 },
    })
  })

  it("hands a test to a made-up server, leaves it there and opens its result", async () => {
    const { bench, request, account } = page()
    if (request.locked) throw new Error("no open days")
    void bench.startOnServer(request, account)
    await Promise.resolve()
    bench.stop()
    expect(bench.get().note?.kind).toBe("left")
    await new Promise((resolve) => setTimeout(resolve, 5))
    const [run] = bench.get().setup.datasets[0]?.runs ?? []
    expect(run).toMatchObject({ onServer: true, end: null })
    await bench.open(run?.id ?? "")
    const { outcome, progress, setup } = bench.get()
    expect(progress).toEqual({ phase: "idle" })
    expect(outcome).toMatchObject({
      saved: "saved",
      checks: { real: outcome?.result.all },
    })
    expect(outcome?.result.all.trades).toBeGreaterThan(100)
    expect(setup.datasets[0]?.runs[0]?.end?.kind).toBe("result")
  })

  it("takes a stopped run out of the count", async () => {
    const { bench, request, account } = page()
    await bench.start(request, account)
    bench.stop()
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(bench.get().outcome).toBeNull()
    expect(bench.get().setup.datasets[0]?.tries).toBe(0)
  })

  it("has no locked weeks and saves no rule, and says so", async () => {
    const { bench } = page()
    await bench.start(
      {
        datasetId: "practice-15m",
        locked: true,
        ruleId: "any",
        reaction: BOT_REACTION,
      },
      DEFAULT_ACCOUNT
    )
    expect(bench.get().note?.text).toBe("No week is locked in the practice.")
    const [dataset] = bench.get().setup.datasets
    const settings = dataset && settingsFor(dataset, [])
    const made = settings && openRequest(settings, dataset)
    if (!made?.ok || made.request.locked) throw new Error("no rule")
    expect(await bench.commit({ name: "Mine", rule: made.request.rule })).toBe(
      "Nothing is saved in the practice."
    )
  })
})
