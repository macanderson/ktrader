/**
 * Every setting of the settings area and everything that a page reads on the server has a
 * capability too, or a reason. A new one fails here until it has. `parity.test.ts` has the
 * same for the addresses.
 */
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"

import {
  CAPABILITIES,
  type CapabilityName,
} from "@ktrader/capabilities/registry"
import { expect, it } from "vitest"

import { fieldsOf, SETTINGS_PAGES } from "../../lib/settings/registry"
import type { ReadingName } from "../pages/readings"

const DEVICE =
  "It is kept in the browser of one device, where no agent's change could reach it."

/** The capability and its field that change a setting, or a sentence that says why there is none. */
const SETTINGS: Record<string, [CapabilityName, string] | string> = {
  watchFalseAlarms: ["settings_save", "falseAlarms"],
  watchTellsDoubt: ["settings_save", "mailWhenInDoubt"],
  "agent-keys": ["agent_settings_save", "order"],
  sharing: ["strategy_share", "strategy"],
  "kalshi-key":
    "A Kalshi key never passes through an agent. kalshi_key_read says whether one is saved.",
  sound: DEVICE,
  notifications: DEVICE,
  backgroundAlerts: DEVICE,
  botAlerts: DEVICE,
  theme: DEVICE,
  "alert-test": "It plays a sound on the device in front of the person.",
  avatar: "It only shows who is signed in.",
  name: "It only shows who is signed in.",
  users: ["user_add", "email"],
  "own-address":
    "Whoever could change it could sign in as the owner, so no agent can, whoever asks.",
  "sign-out-everywhere":
    "It ends the sessions of the person in front of the page, who would not see an agent do it.",
}

it("has a capability for every setting", () => {
  const fields = SETTINGS_PAGES.flatMap((page) =>
    fieldsOf(page).map((field) => ({ page: page.slug, field }))
  )
  const problems = fields.flatMap(({ page, field }) => {
    const entry = SETTINGS[field.key]
    const where = `"${field.key}" of the page /settings/${page} (apps/web/lib/settings/registry.ts)`
    if (entry === undefined)
      return `${where} has no capability. Add a field to settings_save in packages/capabilities/src/registry.ts, save it in apps/web/server/capabilities/changes.ts and name it in SETTINGS of apps/web/server/capabilities/pages-parity.test.ts.`
    if (typeof entry === "string") {
      // What the account keeps can be changed from anywhere.
      return "scope" in field && field.scope === "account"
        ? `${where} is kept in the account, so an agent has to be able to change it.`
        : []
    }
    const [name, input] = entry
    return input in CAPABILITIES[name].input.shape
      ? []
      : `${where}: ${name} has no field "${input}".`
  })
  expect(problems).toEqual([])
  expect(Object.keys(SETTINGS).sort()).toEqual(
    fields.map(({ field }) => field.key).sort()
  )
})

/** What tells the same, and the function that both read it with. Or a sentence that says why there is none. */
const PAGES: Record<
  ReadingName,
  /** `loader`: the file below `apps/web` that calls the function for the page. Left out, it is `readings.ts` itself. */
  { names: CapabilityName[]; reader: string; loader?: string } | string
> = {
  account: "It is the name and the picture of whoever is signed in.",
  missing:
    "It is a notice for whoever sets up the server. system_health says what does not run.",
  settings:
    "It says which fields are locked. settings_read has the values, and a page reads those at /api/settings.",
  shared: { names: ["shared_strategies_list"], reader: "readShared" },
  trading: { names: ["trading_overview"], reader: "readTrading" },
  contract: { names: ["trading_overview"], reader: "readContract" },
  strategies: { names: ["strategies_list"], reader: "readStrategiesPage" },
  strategy: { names: ["strategy_read"], reader: "readStrategyResults" },
  strategyRuns: { names: ["strategy_runs"], reader: "readVersionRuns" },
  bot: { names: ["bot_status"], reader: "readBot" },
  newestRun: { names: ["bot_ledger"], reader: "readRunLedger" },
  botSwitch: { names: ["bots_list"], reader: "readBotList" },
  bots: { names: ["bots_list"], reader: "readBots" },
  wakes: {
    names: ["shepherd_read"],
    reader: "newestWakes",
    loader: "app/shepherd/load.ts",
  },
  candidates: {
    names: ["candidates_list"],
    reader: "candidatesPage",
    loader: "app/shepherd/candidates.ts",
  },
  labResults: {
    names: ["lab_overview"],
    reader: "overviewOf",
    loader: "lib/lab/experiments/load.ts",
  },
  labSearch: {
    names: ["search_read"],
    reader: "readSearch",
    loader: "lib/lab/search/load.ts",
  },
  labBench: {
    names: ["bench_read"],
    reader: "strategyBenchOf",
    loader: "lib/lab/bench/load.ts",
  },
  labGaps: {
    names: ["gap_scan_read"],
    reader: "gapScanOf",
    loader: "lib/lab/gaps/load.ts",
  },
  experiments: {
    names: ["experiments_list"],
    reader: "experimentsPage",
    loader: "lib/lab/experiments/load.ts",
  },
  experiment: {
    names: ["experiment_read"],
    reader: "experimentWith",
    loader: "lib/lab/experiments/load.ts",
  },
  changes: {
    names: ["changes_list"],
    reader: "readChangeLog",
    loader: "lib/lab/experiments/load.ts",
  },
  backtest: { names: ["backtest_setup"], reader: "readSetup" },
  journal: { names: ["journal_read"], reader: "readJournal" },
  lab: { names: ["lab_read"], reader: "readLab" },
  labStrategies: {
    names: ["strategy_catalog"],
    reader: "readLabStrategies",
  },
  labStrategy: { names: ["strategy_catalog"], reader: "readLabStrategy" },
  news: { names: ["news_read"], reader: "readNews" },
  flow: {
    names: ["flow_history"],
    reader: "readFlowHistory",
    loader: "app/flow/kept.ts",
  },
}

it("has a capability for everything that a page reads, from the same function", () => {
  const sources = readdirSync(import.meta.dirname)
    .filter((file) => file.endsWith(".ts") && !file.includes(".test."))
    .map((file) => readFileSync(path.join(import.meta.dirname, file), "utf8"))
  const WEB = path.resolve(import.meta.dirname, "..", "..")
  for (const [page, entry] of Object.entries(PAGES))
    if (typeof entry === "string") expect(entry, page).toMatch(/\.$/)
    else {
      const calls = new RegExp(`\\b${entry.reader}\\(`)
      const file = entry.loader ?? "server/pages/readings.ts"
      const why = `The page reading "${page}" and ${entry.names.join()} have to read with one function, ${entry.reader}, or they can tell different things. Look at apps/web/${file} and apps/web/server/capabilities.`
      expect(calls.test(readFileSync(path.join(WEB, file), "utf8")), why).toBe(
        true
      )
      expect(
        sources.some((source) => calls.test(source)),
        why
      ).toBe(true)
      for (const name of entry.names)
        expect(CAPABILITIES[name].effect, name).toBe("read")
    }
})
