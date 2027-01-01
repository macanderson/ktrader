/**
 * Whatever the app's own pages can read or do through an address, the agent, MCP and the
 * CLI can too, by a capability. A new route fails here until it has one or a reason.
 */
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

import {
  CAPABILITIES,
  type CapabilityName,
  isCapabilityName,
  NAMES,
} from "@ktrader/capabilities/registry"
import { expect, it } from "vitest"

import type { BotCommand } from "../../app/bot/api"
import type { BotListChange } from "../../app/bots/api"
import { JOBS } from "@ktrader/live/jobs/runs"

import { CHANGES, READERS } from "./handlers"

const API = path.resolve(import.meta.dirname, "..", "..", "app", "api")

const ROUTES: Record<string, CapabilityName[] | string> = {
  "agent/settings": ["agent_settings_read", "agent_settings_save"],
  "agent/turn": "It is the agent.",
  capabilities: "It is the list itself.",
  "capabilities/openapi": "It is the list itself, as an OpenAPI document.",
  "pages/[name]":
    "What a page shows, for a frontend. The capabilities read the same from the same loaders.",
  "capabilities/[name]": "It is the way in to all of them.",
  mcp: "It is the way in for other agents.",
  backtest: ["backtest_setup"],
  "backtest/rules": ["rule_commit"],
  "backtest/runs": ["backtest_run", "backtest_result", "backtest_look"],
  "backtest/runs/[run]/result":
    "The browser hands in a result it worked out. backtest_run works it out on the server.",
  "backtest/shards/[dataset]/[shard]":
    "Raw data for the browser's own simulator. backtest_run reads it on the server.",
  bot: ["bot_status"],
  "bot/accounts": ["accounts_read"],
  "bot/activity": ["bot_activity"],
  "bot/commands": ["bot_start", "bot_stop"],
  "bot/history": ["bot_history"],
  "bot/own-trades": ["own_price_save", "journal_read"],
  "bot/report": ["bot_report"],
  "bot/runs/delete": ["bot_run_delete"],
  "bot/watch": ["watch_read"],
  coins: ["markets_list", "signals_now", "bot_activity"],
  bots: [
    "bots_list",
    "bot_create",
    "bot_rename",
    "bot_shares_set",
    "bot_put_away",
  ],
  "bots/run": ["bot_ledger"],
  "bots/summary": ["bots_summary"],
  "strategies/runs": ["strategy_runs"],
  "jobs/health": ["system_health"],
  "kalshi/check": ["kalshi_check"],
  "recorder/health": ["system_health"],
  session: "Signing in takes the owner's key.",
  "session/csp": "Browsers report blocked content here.",
  "session/sign-out": "It ends a browser's session.",
  settings: ["settings_read", "settings_save"],
  start: ["markets_list", "signals_now", "coin_history"],
  "strategies/results": ["strategies_list", "strategy_read"],
  "strategies/delete": ["strategy_delete", "rule_delete"],
  "strategies/restore": ["strategy_restore"],
  stream: ["market_read", "signals_now"],
  trading: ["trading_overview"],
}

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

const routes = readdirSync(API, { recursive: true, encoding: "utf8" })
  .filter((file) => path.basename(file) === "route.ts")
  .map((file) => path.dirname(file).split(path.sep).join("/"))

it("has a capability for every address of the app", () => {
  const found = routes.filter((route) => !route.startsWith("cron/")).sort()
  expect(Object.keys(ROUTES).sort()).toEqual(found)
  for (const [route, names] of Object.entries(ROUTES))
    if (typeof names === "string") expect(names, route).toMatch(/\.$/)
    else for (const name of names) expect(isCapabilityName(name)).toBe(true)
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
