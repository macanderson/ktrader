import { mkdtempSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import type { CodingEntry } from "@ktrader/agent/sessions"
import { expect, it } from "vitest"

import { runTurn, type TurnAsked } from "./turn"

const STAND_IN = path.join(import.meta.dirname, "testing", "stella.mjs")

function run(prompt: string | null, rest: Partial<TurnAsked> = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "turn-"))
  const log = path.join(dir, "log")
  const entries: CodingEntry[] = []
  const read: string[] = []
  let cost = 0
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
      ...rest,
    },
    {
      onRead: (id) => read.push(id),
      onEntry: (entry) => entries.push(entry),
      onSteered: (text) => steered.push(text),
      onCost: (usd) => (cost += usd),
    }
  )
  return {
    turn,
    entries,
    read,
    cost: () => cost,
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
