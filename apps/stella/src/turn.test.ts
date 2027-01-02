import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import type { CodingEntry } from "@ktrader/agent/sessions"
import { afterEach, describe, expect, it, vi } from "vitest"

import { openCosts } from "./cost"
import { runTurn, type TurnAsked } from "./turn"

const STAND_IN = path.join(import.meta.dirname, "testing", "stella.mjs")
const LIMIT_MS = 55 * 60_000

function run(prompt: string | null, rest: Partial<TurnAsked> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "turn-"))
  const log = path.join(dir, "log")
  const entries: CodingEntry[] = []
  const read: string[] = []
  let cost = 0
  const costs: { usd: number; isReported: boolean }[] = []
  const steered: string[] = []
  const turn = runTurn(
    {
      command: [process.execPath, STAND_IN],
      cwd: dir,
      env: { PATH: process.env.PATH, CODING_TEST_LOG: log },
      model: "anthropic/newest",
      overlay: "/etc/stella/medium.toml",
      resume: null,
      prompt,
      dearestUsd: 0,
      heardLetters: 0,
      limitMs: LIMIT_MS,
      ...rest,
    },
    {
      onRead: (id) => read.push(id),
      onEntry: (entry) => entries.push(entry),
      onSteered: (text) => steered.push(text),
      onCost: (usd, isReported) => {
        cost += usd
        costs.push({ usd, isReported })
      },
    }
  )
  return {
    turn,
    entries,
    read,
    cost: () => cost,
    costs,
    steered,
    asked: () =>
      JSON.parse(readFileSync(log, "utf8")) as {
        args: string[]
        prompt: string
      },
  }
}

it("tells what a turn said, did and cost, with the work of a subagent as one line", async () => {
  const { turn, entries, read, cost, steered, asked } = run(
    "say Hello\nuse pnpm check\ndelegate Read the docs\nsteer more"
  )
  expect(await turn.ended).toEqual({ ok: true, problem: null })
  expect(entries).toEqual([
    { kind: "said", text: "Hello" },
    { kind: "did", text: "bash: pnpm check" },
    { kind: "did", text: "subagent: Read the docs" },
  ])
  expect(read).toEqual(["ses-1-2"])
  expect(cost()).toBe(0.75)
  expect(steered).toEqual(["[whistle — steering from another session] more"])
  expect(asked().args).toEqual([
    "run",
    "--output-format",
    "stream-json",
    "--model",
    "anthropic/newest",
    "--config-overlay",
    "/etc/stella/medium.toml",
    "-",
  ])
})

it("goes on with a turn that was cut off, without a message", async () => {
  const { turn, asked } = run(null, { resume: "ses-7", overlay: null })
  expect(await turn.ended).toEqual({ ok: true, problem: null })
  expect(turn.stella()).toBe("ses-7")
  expect(asked().args.slice(-2)).toEqual(["--resume", "ses-7"])
  expect(asked().prompt).toBe("")
})

it("says when a turn has to go on before Stella takes a prompt", async () => {
  const cut = await run("say x", { resume: "ses-cut" }).turn.ended
  expect(cut).toMatchObject({ ok: false, isPartway: true })
  const rest = await run(null, { resume: "ses-cut" }).turn.ended
  expect(rest).toEqual({ ok: true, problem: null })
})

it("says why a turn failed", async () => {
  expect(await run("fail unknown model").turn.ended).toEqual({
    ok: false,
    problem: "unknown model",
  })
  expect(await run("crash out of memory").turn.ended).toEqual({
    ok: false,
    problem: "out of memory",
  })
  const missing = run("say x", { command: ["/no/such/stella"] })
  expect((await missing.turn.ended).ok).toBe(false)
})

it("takes a turn that had just ended for a finished one", async () => {
  const { turn } = run(
    "fail session finished its last turn, so there is nothing to continue."
  )
  expect(await turn.ended).toEqual({ ok: true, problem: null })
})

it("can be stopped", async () => {
  const { turn, read } = run("wait")
  await expect.poll(() => read.length).toBe(1)
  turn.stop()
  expect(await turn.ended).toEqual({ ok: false, problem: "terminated" })
})

describe("what an answer counts that nobody gave a cost for", () => {
  // A million tokens written cost $20 at Opus 5.6, and $50 at the dearest model that is known.
  const answer = {
    type: "step_usage",
    model: "claude-opus-5-6",
    input_tokens: 0,
    output_tokens: 1_000_000,
    cached_input_tokens: 0,
    cost_usd: 0,
    complete: true,
  }
  const counted = async (...events: object[]) => {
    const { turn, costs } = run(
      events.map((event) => `event ${JSON.stringify(event)}`).join("\n")
    )
    expect(await turn.ended).toEqual({ ok: true, problem: null })
    // The first is the answer with which the stand-in begins every turn.
    expect(costs[0]).toEqual({ usd: 0.25, isReported: true })
    return costs.slice(1)
  }

  it("is the price of its model, whichever way Stella leaves the cost out", async () => {
    const { cost_usd: _, ...unsaid } = answer
    const guess = { usd: 20, isReported: false }
    expect(
      await counted(
        unsaid,
        // Stella has no price for the model.
        answer,
        // The provider ended without its last word, so this is Stella's own estimate.
        { ...answer, cost_usd: 1, complete: false }
      )
    ).toEqual([guess, guess, guess])
  })

  it("is the dearest price that is known for any other model", async () => {
    expect(await counted({ ...answer, model: "a/new-one" })).toEqual([
      { usd: 50, isReported: false },
    ])
  })

  it("is never below Stella's own estimate", async () => {
    expect(await counted({ ...answer, cost_usd: 30, complete: false })).toEqual(
      [{ usd: 30, isReported: false }]
    )
  })

  it("takes the cached tokens out of those that were read, and adds those put into the cache", async () => {
    const [cost] = await counted({
      ...answer,
      input_tokens: 1_000_000,
      cached_input_tokens: 500_000,
      cache_write_tokens: 1_000_000,
      output_tokens: 0,
    })
    expect(cost?.usd).toBeCloseTo(0.5 * 4 + 0.5 * 0.2 + 4 * 1.25)
  })

  it("counts an answer that broke off: its tokens, or else like the dearest so far", async () => {
    const broken = {
      type: "usage_incomplete",
      model: "claude-opus-5-6",
      reason: "provider_error",
    }
    const { input_tokens, output_tokens, cached_input_tokens } = answer
    const usage = { input_tokens, output_tokens, cached_input_tokens }
    expect(
      await counted(
        broken,
        { ...broken, partial: { usage, cost_usd: 0 } },
        { ...broken, reason: "timeout" }
      )
    ).toEqual([
      { usd: 0.25, isReported: false },
      { usd: 20, isReported: false },
      { usd: 20, isReported: false },
    ])
  })

  it("counts a first answer that broke off as what was asked, or like the dearest of the session", async () => {
    const first = async (rest: Partial<TurnAsked>) => {
      const { turn, costs } = run(
        // The stand-in begins with this one, and no answer before it says a cost.
        `event ${JSON.stringify({ type: "usage_incomplete", reason: "timeout" })}`,
        { ...rest, env: { PATH: process.env.PATH, CODING_TEST_FIRST: "none" } }
      )
      expect(await turn.ended).toEqual({ ok: true, problem: null })
      return costs
    }
    const [asked] = await first({})
    expect(asked?.isReported).toBe(false)
    expect(asked?.usd).toBeGreaterThan(0)
    // A turn that goes on reads the whole conversation again, also when nothing new is asked.
    const goesOn = openCosts({
      ...{ model: "anthropic/newest", prompt: null, dearestUsd: 0 },
      heardLetters: 300_000,
    })({ type: "usage_incomplete" })
    expect(goesOn?.isReported).toBe(false)
    expect(goesOn?.usd).toBeGreaterThan(100 * (asked?.usd ?? 0))
    expect(await first({ dearestUsd: 3 })).toEqual([
      { usd: 3, isReported: false },
    ])
  })

  it("leaves a cost alone that was reported, and a zero for no tokens", async () => {
    expect(
      await counted({ ...answer, cost_usd: 3 }, { ...answer, output_tokens: 0 })
    ).toEqual([
      { usd: 3, isReported: true },
      { usd: 0, isReported: true },
    ])
  })
})

describe("the time limit of a turn", () => {
  afterEach(() => {
    vi.useRealTimers()
  })
  const onTestClock = () =>
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const timedOut = {
    ok: false,
    problem: "The turn timed out: it ran for 55 minutes, which is its limit.",
  }

  it("ends a turn that hangs, and says that it timed out", async () => {
    onTestClock()
    const { turn, read } = run("wait")
    await vi.waitFor(() => {
      expect(read.length).toBe(1)
    })
    vi.advanceTimersByTime(LIMIT_MS)
    expect(await turn.ended).toEqual(timedOut)
  })

  it("ends one that ignores the stop while its output is held open", async () => {
    onTestClock()
    const { turn, entries } = run("hang")
    await vi.waitFor(() => {
      expect(entries.length).toBe(1)
    })
    vi.advanceTimersByTime(LIMIT_MS)
    // The time that Stella has to end by itself.
    vi.advanceTimersByTime(10_000)
    expect(await turn.ended).toEqual(timedOut)
    process.kill(Number(entries[0]?.text.split(" ").at(-1)))
  })

  it("leaves the end of a turn alone that was over in time", async () => {
    onTestClock()
    const { turn } = run("say Hello")
    expect(await turn.ended).toEqual({ ok: true, problem: null })
    expect(vi.getTimerCount()).toBe(0)
  })
})
