/**
 * No command about an experiment can be left out of `RESEARCH_LOG`, and what it keeps reaches
 * no agent through the log of changes. To add a command: give it a line there.
 */
import { ask, settle, take } from "@ktrader/capabilities/approval"
import { CAPABILITIES, isChange, NAMES } from "@ktrader/capabilities/registry"
import { expect, it } from "vitest"

import { labBench, UNSEEN } from "../testing/lab"
import { NOW, OWNER } from "../testing/tools"

import { logRuleOf, RESEARCH_LOG, type ResearchChange } from "./research-log"
import { callsForAgent } from "./sealed-changes"
import { changeApprovals } from "./store"

const bench = labBench()
const fieldsOf = (name: ResearchChange): string[] =>
  Object.keys(CAPABILITIES[name].input.shape).sort()
const COMMANDS = Object.keys(RESEARCH_LOG) as ResearchChange[]

const A_BOT = "changes a bot, and the log shows it whole"
const A_SETTING = "changes a setting, and the log shows it whole"
const A_SESSION = "names a session by its title, and holds nothing of it"
const A_USER = "is about somebody who may sign in, and no command of the Lab"
const AN_ISSUE = "writes a text to GitHub, and no command of the Lab"
const A_FACTORY =
  "belongs to the ledger of the factory, where nothing is kept from agents but under a seal"
const A_REPORT = "belongs to the library of reports, and no command of the Lab"
const A_RULE = "is about a rule for a test, and no command of the Lab"
/** The changes without a line in `RESEARCH_LOG`, each with the reason. `experiment` of `why.ts` is only the id that led to one. */
const WITHOUT_LINE: Readonly<Record<string, string>> = {
  bot_start: A_BOT,
  bot_stop: A_BOT,
  bot_set_limits: A_BOT,
  bot_set_money: A_BOT,
  bot_set_kalshi_account: A_BOT,
  bot_start_paper_run: A_BOT,
  bot_assign_strategy: A_BOT,
  bot_assign_strategies: A_BOT,
  bot_start_over: A_BOT,
  bot_move: A_BOT,
  bot_clear_order: A_BOT,
  bot_run_delete: A_BOT,
  bot_create: A_BOT,
  bot_rename: A_BOT,
  bot_shares_set: A_BOT,
  bot_put_away: A_BOT,
  own_price_save: "is a note of what the owner paid",
  settings_save: A_SETTING,
  agent_settings_save: A_SETTING,
  search_set: A_SETTING,
  gap_scan_switch: A_SETTING,
  factory_set: A_SETTING,
  factory_take: A_FACTORY,
  factory_report: A_FACTORY,
  factory_write: A_FACTORY,
  variable_model_save: "keeps a model, and names no experiment",
  shared_strategy_start: "is a user's own start, and names no result",
  shared_strategy_stop: "stops a user's own bot, and holds nothing else",
  job_run: "names a job and nothing else",
  rule_commit: A_RULE,
  rule_delete: A_RULE,
  backtest_look: A_RULE,
  candidate_write: "belongs to the list of candidates, which has its own rules",
  watch_judge: "judges an alarm, and names no experiment",
  coding_send: "belongs to a session, and names no experiment",
  coding_stop: "belongs to a session, and names no experiment",
  artifact_create: A_REPORT,
  artifact_revise: A_REPORT,
  artifact_rename: A_REPORT,
  artifact_delete: A_REPORT,
  statement_save: A_REPORT,
  statement_entries_add:
    "is a line of the owner's cash, and names no experiment",
  statement_entry_remove:
    "is a line of the owner's cash, and names no experiment",
  session_archive: A_SESSION,
  session_topic_set: A_SESSION,
  session_delete: A_SESSION,
  conversation_branch: A_SESSION,
  user_add: A_USER,
  user_invite_again: A_USER,
  user_rename: A_USER,
  user_switch_off: A_USER,
  user_switch_on: A_USER,
  issue_create: AN_ISSUE,
  issue_update: AN_ISSUE,
  issue_comment: AN_ISSUE,
}

it("has every change, or the change is named here with the reason why not", () => {
  const changes = NAMES.filter(isChange)
  for (const name of changes)
    expect(
      (logRuleOf(name) !== null) !== Object.hasOwn(WITHOUT_LINE, name),
      `${name} needs a line in RESEARCH_LOG of apps/web/server/capabilities/research-log.ts, which says which of its fields an agent may read in the log of changes. When it can hold nothing about an experiment, give it a reason in WITHOUT_LINE here instead, and not both.`
    ).toBe(true)
  expect(
    Object.keys(WITHOUT_LINE).filter(
      (name) => !changes.some((one) => one === name)
    )
  ).toEqual([])
})

it.each(COMMANDS)("has every field of %s", (name) => {
  expect(Object.keys(RESEARCH_LOG[name].fields).sort()).toEqual(fieldsOf(name))
})

it.each(
  COMMANDS.filter((name) => typeof RESEARCH_LOG[name].about === "function")
)("keeps what it says is kept of %s", async (name) => {
  await bench.done("experiment_register", UNSEEN)
  const rule = logRuleOf(name)
  /** Every field holds the id, so the rule finds its experiment whichever field it reads. */
  const input = Object.fromEntries(
    fieldsOf(name).map((field) => [
      field,
      /^id$|experimentId$/i.test(field) ? UNSEEN.id : `Secret ${field}.`,
    ])
  )
  const secrets = Object.entries(rule?.fields ?? {})
    .filter(([, said]) => said === "kept")
    .map(([field]) => field)
  await changeApprovals(bench.tools.store, OWNER, (saved) => {
    const asked = ask(saved, {
      ...{ id: "one", capability: name, input, summary: "A change." },
      details: Object.entries(input).map(([label, value]) => ({
        label,
        value,
      })),
      via: "mcp",
      ...{ conversation: null, askedTs: NOW },
    })
    const taken = take(asked, "one", { claim: "one", now: NOW }) ?? []
    return settle(taken, "one", {
      ...{ claim: "one", ok: false, outcome: "Secret outcome." },
    })
  })
  const context = { viewer: OWNER, tools: bench.tools }
  const texts = [
    JSON.stringify(await bench.told("approvals_list", {})),
    JSON.stringify(await bench.told("changes_list", {})),
    JSON.stringify(
      await callsForAgent([{ capability: name, input, ok: true }], context)
    ),
  ]
  for (const text of texts) {
    for (const field of secrets) {
      const value = JSON.stringify(input[field])
      expect(text).not.toContain(`"${field}":${value}`)
      expect(text).not.toContain(`"label":"${field}","value":${value}`)
      expect(text).not.toContain(`Secret ${field}.`)
    }
    if (rule?.outcome !== "shown") expect(text).not.toContain("Secret outcome.")
  }
})
