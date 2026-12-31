/**
 * Every change goes through `invoke.ts` and `carry.ts`, which check who asks and write down
 * what came of it. Nothing else reaches the code that changes something.
 */
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

import { listAll } from "@ktrader/capabilities/registry"
import { expect, it } from "vitest"

const WEB = path.resolve(import.meta.dirname, "..", "..")
const ROOT = path.resolve(WEB, "..", "..")

/** Who may import the handlers that change something. */
const MAY_CHANGE = [
  "apps/web/server/capabilities/carry.ts",
  // Only prepares: the test below reads it.
  "apps/web/server/capabilities/invoke.ts",
]
/** Who may import `carry.ts`. */
const MAY_CARRY = ["apps/web/server/capabilities/invoke.ts"]

const sources = (
  await Promise.all(
    ["apps/web", "apps/cli", "packages/agent", "packages/capabilities"].map(
      async (folder) =>
        (await readdir(path.join(ROOT, folder), { recursive: true }))
          .filter(
            (file) =>
              /\.tsx?$/.test(file) && !/node_modules|\.next|\.test\./.test(file)
          )
          .map((file) => path.join(folder, file))
    )
  )
).flat()
const texts = new Map(
  await Promise.all(
    sources.map(
      async (file) =>
        [file, await readFile(path.join(ROOT, file), "utf8")] as const
    )
  )
)
const thatMatch = (pattern: RegExp): string[] =>
  [...texts].filter(([, text]) => pattern.test(text)).map(([file]) => file)

it("keeps the changes away from everything else", () => {
  expect(texts.size).toBeGreaterThan(200)
  expect(thatMatch(/(?:from|import\()\s*"[^"]*\/carry"/).sort()).toEqual(
    MAY_CARRY
  )
  expect(
    thatMatch(/import[^"]*\bCHANGES\b[^"]*from "\.\/handlers"/).sort()
  ).toEqual(MAY_CHANGE)
  // Two files have this name. `changeBots` of `app/api/bots` carries a change of the list out.
  expect(thatMatch(/from "[^"]*\/changes"/).sort()).toEqual([
    "apps/web/app/api/bots/route.ts",
    "apps/web/server/capabilities/bot-list.ts",
    "apps/web/server/capabilities/handlers.ts",
  ])
  expect(thatMatch(/import \{[^"]*from "[^"]*\/bot-list"/)).toEqual([
    "apps/web/server/capabilities/handlers.ts",
  ])
  expect(thatMatch(/from "[^"]*\/bot-changes"/)).toEqual([
    "apps/web/server/capabilities/changes.ts",
  ])
  expect(thatMatch(/from "[^"]*\/bot-runs"/)).toEqual([
    "apps/web/server/capabilities/bot-changes.ts",
  ])
  // `send` carries a command out.
  expect(thatMatch(/from "[^"]*\/bot-command"/).sort()).toEqual([
    "apps/web/server/capabilities/bot-changes.ts",
    "apps/web/server/capabilities/bot-list.ts",
    "apps/web/server/capabilities/bot-runs.ts",
  ])
  // `candidateChanges` writes an entry that is never taken out.
  expect(thatMatch(/from "(?:\.|[^"]*\/capabilities)\/candidates"/)).toEqual([
    "apps/web/server/capabilities/handlers.ts",
  ])
  // `codingChanges` starts work on code.
  expect(
    thatMatch(/import[^"]*\bcodingChanges\b[^"]*from "[^"]*\/coding"/)
  ).toEqual(["apps/web/server/capabilities/handlers.ts"])
})

it("only prepares in the way in, and leaves the rest to carry.ts", () => {
  const invoke = texts.get("apps/web/server/capabilities/invoke.ts") ?? ""
  expect(invoke).toContain("change.prepare(")
  expect(invoke).not.toMatch(/\.run\b|\brun\s*[(}:,]|\btake\b|\bsettle\b/)
  expect(invoke.match(/\bcarry\(/g)).toHaveLength(1)
})

it("asks both guards of agents where a change comes in", () => {
  expect(texts.get("apps/web/server/capabilities/invoke.ts")).toContain(
    "agentProblem("
  )
  // Whatever chooses a strategy asks whether it is one of our best.
  const runs = texts.get("apps/web/server/capabilities/bot-runs.ts") ?? ""
  expect(runs.match(/\? notOurBest\(|= notOurBest\(/g)).toHaveLength(4)
  const list = texts.get("apps/web/server/capabilities/bot-list.ts") ?? ""
  expect(list.match(/\? notOurBest\(/g)).toHaveLength(1)
})

it("refuses programs and other sites where the owner writes to the agent", () => {
  const file = "apps/web/app/api/agent/turn/route.ts"
  const text = texts.get(file) ?? ""
  expect(text).toContain('senderOf(request.headers) !== "this_site"')
  expect(text).not.toContain("programs:")
})

it("writes down whatever a bot is told", () => {
  for (const { name, effect } of listAll())
    if (name.startsWith("bot_") && effect === "read")
      expect(name).toMatch(/^bot_(status|history|activity|ledger)$/)
})
