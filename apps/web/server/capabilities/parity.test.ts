/**
 * Whatever the app's own pages can read or do through an address, the agent, MCP and the
 * CLI can too, by a capability. A new route, or another method of one that is there, fails
 * here until it has one or a reason. `pages-parity.test.ts` has the same for each setting
 * and for what a page reads on the server.
 */
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

import {
  CAPABILITIES,
  type CapabilityName,
  isCapabilityName,
  isChange,
  NAMES,
} from "@ktrader/capabilities/registry"
import { expect, it } from "vitest"

import type { BotCommand } from "../../app/bot/api"
import type { BotListChange } from "../../app/bots/api"
import { JOBS } from "@ktrader/live/jobs/runs"

import { ON_RECORD } from "../record/account"

import { CHANGES, READERS } from "./handlers"

const API = path.resolve(import.meta.dirname, "..", "..", "app", "api")

/** Every command that the Bot page can send. The type fails when one is missing. */
const COMMANDS: Record<BotCommand["kind"], CapabilityName> = {
  arm: "bot_start",
  stop: "bot_stop",
  limits: "bot_set_limits",
  money: "bot_set_money",
  kalshi_account: "bot_set_kalshi_account",
  paper_run: "bot_start_paper_run",
  assign: "bot_assign_strategy",
  assign_set: "bot_assign_strategies",
  start_over: "bot_start_over",
  clear: "bot_clear_order",
  move: "bot_move",
}

/** The same for the list of the bots. */
const LIST: Record<BotListChange["kind"], CapabilityName> = {
  create: "bot_create",
  rename: "bot_rename",
  shares: "bot_shares_set",
  put_away: "bot_put_away",
}

type Entry = readonly CapabilityName[] | string

/** Every address and method with the capabilities that do the same, or a sentence that says why it has none. */
const ROUTES: Record<string, Entry> = {
  "kalshi/key GET": ["kalshi_key_read"],
  "kalshi/key POST":
    "A key is typed in on the page by its owner. No agent may hold one, so it must not pass through a capability, a conversation or the log of changes.",
  "agent/settings GET": ["agent_settings_read"],
  "agent/settings POST": ["agent_settings_save"],
  "agent/sessions GET": ["session_list", "coding_list"],
  "agent/sessions POST": [
    "session_archive",
    "session_topic_set",
    "session_delete",
    "conversation_branch",
    "coding_send",
    "coding_stop",
  ],
  "agent/sessions/[id] GET": ["conversation_read", "coding_read"],
  "agent/chat GET": "It is the agent, as it answers.",
  "agent/message POST": "It is the agent.",
  "agent/queue POST": "It is the messages that wait for the agent.",
  "agent/stop POST": "It ends an answer of the agent itself.",
  "capabilities GET": "It is the list itself.",
  "capabilities/openapi GET": "It is the list itself, as an OpenAPI document.",
  "artifacts GET": ["artifact_list"],
  "artifacts POST": ["artifact_rename", "artifact_delete"],
  "artifacts/[id] GET": ["artifact_read"],
  "artifacts/[id]/paper GET":
    "The pages of a report before a person prints them. artifact_read has what is on them.",
  "artifacts/[id]/pdf GET":
    "The same report laid out as a PDF for a person to print or keep. artifact_read has what is in it.",
  "artifacts/[id]/picture GET":
    "The first page of a report as a small picture for its card. artifact_read has what is on it.",
  "pages/[name] GET":
    "What a page shows, for a frontend. `pages-parity.test.ts` has each of them.",
  "capabilities/[name] POST": "It is the way in to all of them.",
  "mcp POST": "It is the way in for other agents.",
  "backtest GET": ["backtest_setup"],
  "backtest/jobs POST": ["backtest_run"],
  "backtest/jobs/[run] GET": ["backtest_result"],
  "backtest/rules POST": ["rule_commit"],
  "backtest/runs POST": ["backtest_run", "backtest_result", "backtest_look"],
  "backtest/runs/[run]/result POST":
    "The browser hands in a result it worked out. backtest_run works it out on the server.",
  "backtest/shards/[dataset]/[shard] GET":
    "Raw data for the browser's own simulator. backtest_run reads it on the server.",
  "bot GET": ["bot_status"],
  "bot/accounts GET": ["accounts_read"],
  "bot/activity GET": ["bot_activity"],
  "bot/commands POST": Object.values(COMMANDS),
  "bot/history GET": ["bot_history"],
  "bot/marks GET": ["bot_positions"],
  "bot/own-trades POST": ["own_price_save"],
  "bot/report GET": ["bot_report"],
  "bot/runs/delete POST": ["bot_run_delete"],
  "bot/watch GET": ["watch_read"],
  "coins GET": ["markets_list", "signals_now", "bot_activity"],
  "bots GET": ["bots_list"],
  "bots POST": Object.values(LIST),
  "bots/run GET": ["bot_ledger"],
  "bots/summary GET": ["bots_summary"],
  "bots/compare GET": ["bots_compare"],
  "strategies/runs GET": ["strategy_runs"],
  "gap-scan POST": ["gap_scan_switch"],
  "sharing GET": ["strategy_sharing_read"],
  "sharing POST": ["strategy_share"],
  "shared GET": ["shared_strategies_list"],
  "shared/start POST": ["shared_strategy_start"],
  "shared/stop POST": ["shared_strategy_stop"],
  "jobs/health GET": ["system_health"],
  "kalshi/check GET": ["kalshi_check"],
  "recorder/health GET": ["system_health"],
  "reports/statement GET": ["account_statement"],
  "reports/statement/pdf GET":
    "The same statement laid out as a PDF for a person to keep. account_statement has its numbers.",
  "reports/statement/csv GET":
    "The same trades or cash as a file for a spreadsheet. account_statement lists them.",
  "reports/statement/save POST": ["statement_save"],
  "reports/entries GET": ["account_statement"],
  "reports/entries POST": ["statement_entries_add", "statement_entry_remove"],
  "session GET": "It says who is signed in to a browser.",
  "session POST": "Signing in takes the owner's key.",
  "session/code POST": "It signs a browser in.",
  "session/csp POST": "Browsers report blocked content here.",
  "session/email POST": "It sends a stranger the link that signs them in.",
  "session/everywhere POST":
    "It ends the sessions of browsers, and an agent has none.",
  "session/link POST": "It signs a browser in.",
  "session/sign-out POST": "It ends a browser's session.",
  "settings GET": ["settings_read"],
  "settings POST": ["settings_save"],
  "start GET": ["markets_list", "signals_now", "coin_history"],
  "strategies/results GET": ["strategies_list", "strategy_read"],
  "strategies/delete POST": ["strategy_delete", "rule_delete"],
  "strategies/restore POST": ["strategy_restore"],
  "stream GET": ["market_read", "signals_now"],
  "trading GET": ["trading_overview"],
  "users GET": ["users_list"],
  "users POST": [
    "user_add",
    "user_invite_again",
    "user_rename",
    "user_switch_off",
    "user_switch_on",
  ],
  "users/own-address POST":
    "It opens the owner's own account: whoever could change it through an agent could sign in as the owner.",
}

interface Found {
  /** Its folder below `app/api`. */
  route: string
  source: string
}
const fileOf = (route: string): string => `apps/web/app/api/${route}/route.ts`
const METHODS =
  /export (?:const|function|async function) (GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/g

/** What is wrong, one sentence each: the file, and what to do about it. */
function routeProblems(
  found: readonly Found[],
  entries: Readonly<Record<string, Entry>>
): string[] {
  const problems: string[] = []
  const known = new Set<string>()
  for (const { route, source } of found) {
    const file = fileOf(route)
    const methods = [...source.matchAll(METHODS)].map(([, method]) => method)
    if (methods.length === 0)
      problems.push(
        `${file}: no method was found. Write "export const POST =" or "export async function POST(", so that this check can read it.`
      )
    for (const method of methods) {
      const key = `${route} ${method}`
      known.add(key)
      const entry = entries[key]
      if (entry === undefined)
        problems.push(
          `${file}: ${method} has no capability, so no agent can do what it does. Add one to packages/capabilities/src/registry.ts, bind it in apps/web/server/capabilities/handlers.ts and name it under "${key}" in ROUTES of apps/web/server/capabilities/parity.test.ts. If it is nothing for an agent, give the reason there.`
        )
      else if (typeof entry === "string") {
        if (!/\.$/.test(entry))
          problems.push(`${file}: the reason for ${method} is no sentence.`)
      } else if (
        method !== "GET" &&
        !entry.some(
          (name) => isChange(name) || CAPABILITIES[name].effect === "study"
        )
      )
        problems.push(
          `${file}: ${method} changes something, and the capabilities under "${key}" in ROUTES of apps/web/server/capabilities/parity.test.ts only read. Name the one that makes the change.`
        )
      else if (method !== "GET") {
        const kept = ON_RECORD.filter((name) => entry.includes(name))
        if (
          kept.length > 0 &&
          !(
            source.includes("recorded(") &&
            kept.some((name) => source.includes(`"${name}"`))
          )
        )
          problems.push(
            `${file}: ${method} leaves no line in the record of the account. Wrap the change in recorded(tools, "page", "${kept[0]}", ...) of apps/web/server/record/account.ts.`
          )
      }
    }
  }
  for (const key of Object.keys(entries))
    if (!known.has(key))
      problems.push(
        `There is no "${key}" any more. Take it out of ROUTES of apps/web/server/capabilities/parity.test.ts.`
      )
  return problems
}

const routes = readdirSync(API, { recursive: true, encoding: "utf8" })
  .filter((file) => path.basename(file) === "route.ts")
  .map((file) => path.dirname(file).split(path.sep).join("/"))
const pageRoutes: Found[] = routes
  .filter((route) => !route.startsWith("cron/"))
  .map((route) => ({
    route,
    source: readFileSync(path.join(API, route, "route.ts"), "utf8"),
  }))

it("has a capability for every address of the app and each of its methods", () => {
  expect(pageRoutes.length).toBeGreaterThan(30)
  expect(routeProblems(pageRoutes, ROUTES)).toEqual([])
  for (const names of Object.values(ROUTES))
    if (typeof names !== "string")
      for (const name of names) expect(isCapabilityName(name), name).toBe(true)
})

it("names the file and the fix when a control has no capability", () => {
  const found = [
    {
      route: "bot/sell",
      source: "export const GET = route()\nexport const POST = route()",
    },
  ]
  const [missing, ...others] = routeProblems(found, {
    "bot/sell GET": ["bot_status"],
  })
  expect(others).toEqual([])
  for (const part of [
    "apps/web/app/api/bot/sell/route.ts: POST",
    "packages/capabilities/src/registry.ts",
    "apps/web/server/capabilities/handlers.ts",
    '"bot/sell POST" in ROUTES of apps/web/server/capabilities/parity.test.ts',
  ])
    expect(missing).toContain(part)
  const entries = (entry: Entry) => ({
    "bot/sell GET": ["bot_status"] as const,
    "bot/sell POST": entry,
  })
  expect(routeProblems(found, entries(["bot_status"]))[0]).toContain(
    "only read"
  )
  expect(routeProblems(found, entries("because"))[0]).toContain("no sentence")
  expect(routeProblems(found, entries(["settings_save"]))[0]).toContain(
    "no line in the record"
  )
  expect(routeProblems([], entries("Gone.")).join()).toContain("any more")
  expect(routeProblems([{ route: "x", source: "" }], {})[0]).toContain(
    "apps/web/app/api/x/route.ts: no method"
  )
})

it("has no other way in: a change goes through an address", () => {
  const WEB = path.resolve(API, "..", "..")
  for (const folder of ["app", "components", "lib", "server"])
    for (const file of readdirSync(path.join(WEB, folder), {
      recursive: true,
      encoding: "utf8",
    }))
      if (/\.tsx?$/.test(file) && !file.includes(".test."))
        expect(
          /^\s*["']use server["']/m.test(
            readFileSync(path.join(WEB, folder, file), "utf8")
          ),
          `apps/web/${folder}/${file} has a server action, which this check cannot see. Make it a route below apps/web/app/api.`
        ).toBe(false)
})

it("lets a program's token in only where the guard for agents is asked", () => {
  const open = routes.filter((route) =>
    /\bprograms\b|requireOwnerOrProgram/.test(
      readFileSync(path.join(API, route, "route.ts"), "utf8")
    )
  )
  expect(open.sort()).toEqual([
    "capabilities",
    "capabilities/[name]",
    "capabilities/openapi",
    "mcp",
  ])
})

it("has one for every command of a bot and of the list, and each is written down as a change", () => {
  for (const name of [...Object.values(COMMANDS), ...Object.values(LIST)])
    expect(Object.hasOwn(CHANGES, name), name).toBe(true)
})

it("can run every scheduled job", () => {
  const jobs = routes
    .filter((route) => route.startsWith("cron/"))
    .map((route) => route.slice("cron/".length))
  expect([...JOBS].sort()).toEqual(jobs.sort())
  expect([...CAPABILITIES.job_run.input.shape.job.options].sort()).toEqual(
    [...JOBS].sort()
  )
})

it("does each of them in one place", () => {
  expect([...Object.keys(READERS), ...Object.keys(CHANGES)].sort()).toEqual(
    [...NAMES].sort()
  )
})
