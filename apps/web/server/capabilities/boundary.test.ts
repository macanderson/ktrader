/**
 * What makes it impossible for a program to give the owner's yes: nothing but the two
 * routes that need the owner's own page can reach the code that says it. And every change
 * goes through `carry.ts`, which checks who asks and writes down what came of it.
 */
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

import { listAll, NAMES } from "@ktrader/capabilities/registry"
import { expect, it } from "vitest"

const WEB = path.resolve(import.meta.dirname, "..", "..")
const ROOT = path.resolve(WEB, "..", "..")

/** Who may import `approve.ts`. A new line here lets something else say yes for the owner. */
const MAY_APPROVE = [
  // The buttons of a card.
  "apps/web/app/api/agent/approvals/route.ts",
  // The owner's own message, read by `@ktrader/capabilities/yes`.
  "apps/web/server/agent/turn.ts",
]
/** Who may import the handlers that change something. */
const MAY_CHANGE = [
  "apps/web/server/capabilities/carry.ts",
  // Only prepares: the test below reads it.
  "apps/web/server/capabilities/invoke.ts",
]
/** Who may import `carry.ts`: the owner's yes, and an agent's own change. */
const MAY_CARRY = [
  "apps/web/server/capabilities/approve.ts",
  "apps/web/server/capabilities/invoke.ts",
]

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

it("lets only the owner's page and the owner's message approve", () => {
  expect(texts.size).toBeGreaterThan(200)
  expect(thatMatch(/(?:from|import\()\s*"[^"]*\/approve"/).sort()).toEqual(
    MAY_APPROVE
  )
})

it("keeps the changes away from everything else", () => {
  expect(thatMatch(/(?:from|import\()\s*"[^"]*\/carry"/).sort()).toEqual(
    MAY_CARRY
  )
  expect(
    thatMatch(/import[^"]*\bCHANGES\b[^"]*from "\.\/handlers"/).sort()
  ).toEqual(MAY_CHANGE)
  expect(thatMatch(/from "[^"]*\/changes"/)).toEqual([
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
    "apps/web/server/capabilities/bot-runs.ts",
  ])
  // `candidateChanges` writes an entry that is never taken out.
  expect(thatMatch(/from "(?:\.|[^"]*\/capabilities)\/candidates"/)).toEqual([
    "apps/web/server/capabilities/handlers.ts",
  ])
})

it("carries out for a program only its own change, and never in the owner's name", () => {
  const invoke = texts.get("apps/web/server/capabilities/invoke.ts") ?? ""
  expect(invoke).toContain("change.prepare(")
  expect(invoke).not.toMatch(/\.run\b|\brun\s*[(}:,]|\btake\b|\bsettle\b/)
  expect(invoke.match(/\bcarry\(/g)).toHaveLength(1)
  expect(invoke).toContain("by: null")
  expect(invoke).toContain("asking: false")
  expect(invoke).not.toContain("personProblem")
})

it("refuses programs and other sites where an approval is given", () => {
  for (const file of [
    "apps/web/app/api/agent/approvals/route.ts",
    "apps/web/app/api/agent/turn/route.ts",
  ]) {
    const text = texts.get(file) ?? ""
    expect(text, file).toContain('senderOf(request.headers) !== "this_site"')
    expect(text, file).not.toContain("programs:")
  }
})

it("gives a model no tool that answers a request", () => {
  for (const { name, effect } of listAll()) {
    if (/approv|confirm|answer/.test(name)) expect(effect, name).toBe("read")
    // Whatever a bot is told is a change, so it is written down.
    if (name.startsWith("bot_") && effect === "read")
      expect(name).toMatch(/^bot_(status|history|activity)$/)
  }
  expect(NAMES).toContain("approvals_list")
})
