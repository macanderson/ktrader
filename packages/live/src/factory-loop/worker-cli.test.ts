/** The worker at a terminal, against a stand-in for the `ktrader` command: no network and no key. */
import { execFile } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { afterEach, beforeEach, expect, it } from "vitest"

const run = promisify(execFile)
const CLI = fileURLToPath(new URL("./worker-cli.ts", import.meta.url))
const TSX = fileURLToPath(
  new URL("../../node_modules/.bin/tsx", import.meta.url)
)

/** Writes down what it is asked, hands out one ticket and then none. */
const STAND_IN = `
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
const [name] = process.argv.slice(2)
const input = readFileSync(0, "utf8")
const here = process.env.STAND_IN
appendFileSync(here + "/asked", JSON.stringify([name, JSON.parse(input)]) + "\\n")
if (name === "factory_take" && existsSync(here + "/taken")) {
  process.stderr.write("No ticket waits. (no_ticket)\\n")
  process.exit(1)
}
const refusal = process.env.REFUSES
if (name === "factory_report" && refusal && JSON.parse(input).how === "done") {
  process.stderr.write(refusal + "\\n")
  process.exit(1)
}
if (name === "factory_take") writeFileSync(here + "/taken", "")
const work = { id: "ideas:1", job: "ideas", task: "Think.", until: 5 }
console.log(JSON.stringify(name === "factory_read" ? { work } : { done: "The ticket ideas:1 is yours or done." }))
`

let folder: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "worker-cli-"))
  writeFileSync(join(folder, "ktrader.mjs"), STAND_IN)
})
afterEach(() => {
  rmSync(folder, { recursive: true })
})
const work = async (args: string[], env: object = {}) => {
  const ended = await run(TSX, [CLI, ...args], {
    env: {
      ...process.env,
      ...{ KTRADER_AGENT: "box", KTRADER_TOKEN: "secret", STAND_IN: folder },
      ...{ KTRADER_CLI: join(folder, "ktrader.mjs"), ...env },
    },
  }).then(
    ({ stdout }) => ({ code: 0, words: stdout }),
    ({ code, stderr }: { code: number; stderr: string }) => ({
      ...{ code, words: stderr },
    })
  )
  return ended
}
const asked = () =>
  readFileSync(join(folder, "asked"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as [string, Record<string, unknown>])

it("gives the ticket to a command, which sees no key, and hands its answer on", async () => {
  const answer = `let text = ""
process.stdin.on("data", (part) => (text += part)).on("end", () => {
  const { task } = JSON.parse(text)
  const names = Object.keys(process.env).filter((name) => name.startsWith("KTRADER"))
  console.log(JSON.stringify({ answer: { task, names, kept: process.env.MODEL_KEY }, cost: 7 }))
})`
  const args = ["--jobs", "ideas", "--times", "3", "--keep", "MODEL_KEY"]
  const ended = await work([...args, "--", process.execPath, "-e", answer], {
    MODEL_KEY: "mine",
  })
  expect(ended).toMatchObject({ code: 0 })
  expect(ended.words).toContain("No ticket may go out now.")
  expect(asked()).toEqual([
    ["factory_take", { kind: "session", jobs: ["ideas"] }],
    ["factory_read", { id: "ideas:1" }],
    [
      "factory_report",
      {
        ...{ id: "ideas:1", how: "done", cost: 7, usage: null },
        answer: { task: "Think.", names: [], kept: "mine" },
      },
    ],
    ["factory_take", { kind: "session", jobs: ["ideas"] }],
  ])
})

it("gives the ticket back with the reason when the command breaks", async () => {
  await work(["--", process.execPath, "-e", "console.log('not JSON')"])
  expect(asked().at(-1)).toEqual([
    "factory_report",
    {
      ...{ id: "ideas:1", how: "failed", cost: null, usage: null },
      error: expect.stringContaining("not JSON") as string,
    },
  ])
})

it("gives the ticket back when its answer is refused, and goes on with the next one", async () => {
  const answer = "console.log(JSON.stringify({ answer: 1, cost: 7, usage: 5 }))"
  const args = ["--times", "2", "--", process.execPath, "-e", answer]
  const REFUSES = "The registry has no experiment x. (no_experiment)"
  const ended = await work(args, { REFUSES })
  expect(ended).toMatchObject({ code: 0 })
  expect(ended.words).toContain("No ticket may go out now.")
  expect(asked().at(-2)).toEqual([
    "factory_report",
    {
      ...{ id: "ideas:1", how: "failed", cost: 7, usage: 5 },
      error: REFUSES,
    },
  ])
})

it("gives nothing back when nobody knows whether the answer was taken", async () => {
  const REFUSES = "ktrader.test broke off before the answer came."
  const ended = await work(["--dice"], { REFUSES })
  expect(ended).toMatchObject({ code: 1 })
  expect(asked().at(-1)?.[1]).toMatchObject({ how: "done" })
})

it("draws ideas by chance as a worker without a model", async () => {
  expect(await work(["--dice"])).toMatchObject({ code: 0 })
  expect(asked()[0]).toEqual(["factory_take", { kind: "lab", jobs: ["ideas"] }])
  const { answer } = asked().at(-1)?.[1] as { answer: { ideas: unknown[] } }
  expect(answer.ideas).toHaveLength(10)
})

it("says what is wrong with its use, and asks for nothing then", async () => {
  for (const [args, env, words] of [
    [[], {}, "--dice or a command"],
    [["--dice"], { KTRADER_AGENT: "" }, "KTRADER_AGENT"],
    [["--kind", "person", "--", "x"], {}, "person is none of"],
    [["--dice", "--times", "0"], {}, "--times"],
  ] as const)
    expect(await work([...args], env)).toMatchObject({
      ...{ code: 2, words: expect.stringContaining(words) as string },
    })
})
