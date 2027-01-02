import { inputProblems } from "./capability"
import { RESULT_SIGN_SAYS } from "@ktrader/core/watch/result-sign"
import { expect, it } from "vitest"

import { chartSummary } from "./chart-summary"
import { CAPABILITIES, isChange, listAll, NAMES } from "./registry"
import { whyOf } from "./why"

const CHANGES = [
  "bot_start",
  "bot_stop",
  "bot_set_limits",
  "bot_set_money",
  "bot_set_kalshi_account",
  "bot_start_paper_run",
  "bot_assign_strategy",
  "bot_assign_strategies",
  "bot_start_over",
  "bot_move",
  "bot_clear_order",
  "bot_run_delete",
  "bot_create",
  "bot_rename",
  "bot_shares_set",
  "bot_put_away",
  "own_price_save",
  "settings_save",
  "agent_settings_save",
  "factory_set",
  "factory_take",
  "factory_report",
  "factory_write",
  "variable_model_save",
  "search_set",
  "job_run",
  "rule_commit",
  "rule_delete",
  "strategy_delete",
  "strategy_restore",
  "gap_scan_switch",
  "strategy_share",
  "shared_strategy_start",
  "shared_strategy_stop",
  "backtest_look",
  "candidate_write",
  "watch_judge",
  "experiment_register",
  "experiment_record_result",
  "experiment_import",
  "experiment_plan_revise",
  "experiment_reading_add",
  "experiment_steps_set",
  "experiment_run_start",
  "strategy_register",
  "strategy_version_add",
  "strategy_version_publish",
  "strategy_retire",
  "coding_start",
  "coding_send",
  "coding_stop",
  "session_archive",
  "session_topic_set",
  "session_delete",
  "conversation_branch",
  "issue_create",
  "issue_update",
  "issue_comment",
  "user_add",
  "user_invite_again",
  "user_rename",
  "user_switch_off",
  "user_switch_on",
  "artifact_create",
  "artifact_revise",
  "artifact_rename",
  "artifact_delete",
  "statement_save",
  "statement_entries_add",
  "statement_entry_remove",
]

it("knows what changes something", () => {
  expect(NAMES.filter(isChange).sort()).toEqual([...CHANGES].sort())
  // A name that sounds like a change has to be one. A backtest reaches nothing that is there already.
  const VERBS =
    /^(start|stop|set|save|assign|clear|move|commit|delete|run|look|write)$/
  for (const name of NAMES)
    if (name.split("_").some((word) => VERBS.test(word)))
      expect(isChange(name), name).toBe(name !== "backtest_run")
})

/** The changes that ask for no reason and no expected result (`why.ts`), each with what has it instead. */
const WITHOUT_WHY: Readonly<Record<string, string>> = {
  bot_rename: "a name changes nothing else",
  shared_strategy_start: "is a user's own start, and none of the Lab's",
  shared_strategy_stop: "a user's stop is never held up",
  own_price_save: "a note of what the owner paid",
  job_run: "a job runs on its schedule anyway",
  rule_commit: "saves a rule for a test, and the test is the reason",
  backtest_look: "a test, which changes nothing that trades",
  candidate_write: "has a claim of its own",
  watch_judge: "has a field that says why, and changes no bot",
  factory_take: "asks for work",
  factory_report: "says what came of the work",
  factory_write: "each row says what it is about",
  variable_model_save:
    "adds a document that nothing reads until a rule names it",
  experiment_register: "has a hypothesis of its own",
  experiment_record_result: "is what came of a hypothesis",
  experiment_import: "copies an old record",
  experiment_plan_revise: "the plan is the reason",
  experiment_reading_add: "is what was measured",
  experiment_steps_set: "a list of what is still to do",
  experiment_run_start: "has the hypothesis of its experiment",
  strategy_register: "has a thesis of its own",
  strategy_version_add: "has a note, and the experiment that it came out of",
  strategy_version_publish: "changes no bot",
  strategy_retire: "has a field that says why",
  coding_start: "has a task of its own",
  coding_send: "belongs to a task",
  coding_stop: "belongs to a task",
  session_archive: "hides a row of a list",
  session_topic_set: "moves a row of a list",
  session_delete: "tidies a list, and the log of changes stays",
  conversation_branch: "copies what was said",
  issue_create:
    "is a text for people and agents, and changes nothing that trades",
  issue_update: "changes a text, and nothing that trades",
  issue_comment: "is a text, and changes nothing that trades",
  user_add: "is the owner's own request, and changes nothing that trades",
  user_invite_again: "sends a mail once more",
  user_rename: "a name changes nothing else",
  user_switch_off: "is the owner's own request",
  user_switch_on: "is the owner's own request",
  artifact_create: "is a text to keep, and changes nothing that trades",
  artifact_revise: "adds a version of a text, and the older ones stay",
  artifact_rename: "a name changes nothing else",
  artifact_delete: "tidies a list, and the log of changes stays",
  statement_save: "is a text to keep, and changes nothing that trades",
  statement_entries_add: "each line says what it was, and no money moves",
  statement_entry_remove: "takes back a line, and the log of changes stays",
}

it("asks for the reason and the expected result of every change to a bot, a strategy or a setting", () => {
  for (const name of NAMES) {
    const { required = [] } = listAll().find((one) => one.name === name)
      ?.input as { required?: string[] }
    const asks = ["reason", "expected"].filter((key) => required.includes(key))
    expect(asks, `${name}: put \`...why\` into its input.`).toEqual(
      isChange(name) && !Object.hasOwn(WITHOUT_WHY, name)
        ? ["reason", "expected"]
        : []
    )
  }
})

it("says in plain words that a reason is missing", () => {
  const { input } = CAPABILITIES.bot_stop
  const problems = (given: object): string => {
    const read = input.safeParse({ bot: "paper", ...given })
    return read.success ? "" : inputProblems(read.error)
  }
  expect(problems({ expected: "Nothing." })).toBe(
    "reason: Say why you make this change. The owner reads it in the Lab."
  )
  expect(problems({ reason: "It loses.", expected: "  " })).toMatch(
    /^expected: Say what you expect of this change/
  )
  expect(problems({ reason: "It loses.", expected: "No more loss." })).toBe("")
})

it("reads back from a written input why a change was made", () => {
  const all = {
    reason: "It loses.",
    expected: "It earns.",
    expectedPercentADay: 1.5,
    experiment: "sample-exit",
  }
  expect(whyOf({ bot: "paper", ...all })).toEqual(all)
  expect(whyOf({ reason: "It loses.", expected: "It earns." })).toEqual({
    ...all,
    expectedPercentADay: null,
    experiment: null,
  })
  // From before anybody was asked.
  expect(whyOf({ bot: "paper" })).toBeNull()
})

it("leaves the name output to the command line", () => {
  // `--output json` of apps/cli/src/run.ts says how an answer is printed.
  for (const [name, { input }] of Object.entries(CAPABILITIES))
    expect(Object.keys(input.shape), name).not.toContain("output")
})

it("offers nothing that sends money away", () => {
  // Such a capability has the effect `money`, and `callProblem` refuses it to every agent.
  const effects: string[] = NAMES.map((name) => CAPABILITIES[name].effect)
  expect(effects).not.toContain("money")
})

it("lists each as a tool that every model and MCP client can read", () => {
  for (const { name, description, input } of listAll()) {
    expect(name).toMatch(/^[a-z][a-z_]{2,40}$/)
    expect(description.length).toBeGreaterThan(20)
    // Every description is sent with every turn, to whatever model and client the
    // owner connects. OpenAI's API has refused a tool whose description is longer
    // ("string too long. Expected a string with maximum length 1024"), which fails
    // the whole turn. Say it in fewer words, or put the detail into the answer.
    expect(description.length, name).toBeLessThanOrEqual(1_024)
    expect(input).toMatchObject({ type: "object", additionalProperties: false })
  }
  expect(listAll()).toHaveLength(NAMES.length)
})

it("says what an alarm of the watch means in the words of the sign: agents stop bots by them", () => {
  const { description } = CAPABILITIES.watch_read
  for (const says of Object.values(RESULT_SIGN_SAYS))
    expect(description).toContain(says)
  expect(description).toContain("those in signs can ring by chance more often")
})

it("calls the number of false alarms an aim wherever a model reads or saves it", () => {
  const save = CAPABILITIES.settings_save
  expect(CAPABILITIES.settings_read.description).toContain("the watch aims at")
  expect(save.description).toContain("together aim at")
  expect(save.description).toContain("can ring by chance more often")
  expect(JSON.stringify(listAll())).not.toMatch(
    /false alarms a year[^.]* may give|may ring by chance/
  )
})

it("tells a model of no change that it has to be approved", () => {
  for (const name of NAMES.filter(isChange))
    expect(CAPABILITIES[name].description, name).not.toMatch(
      /asks the owner|has to approve|approval/i
    )
})

it("sums a chart up without its points", () => {
  const summary = chartSummary({
    title: "Bitcoin",
    note: null,
    sources: ["Bitcoin, minute by minute"],
    ts: 0,
    panes: [
      {
        unit: "dollars",
        levels: [],
        series: [
          {
            label: "Bitcoin",
            hue: "main",
            style: "line",
            points: [
              { ts: 1_000, value: 5 },
              { ts: 2_000, value: null },
              { ts: 3_000, value: 9 },
              { ts: 4_000, value: 7 },
            ],
          },
          { label: "Empty", hue: "line-1", style: "line", points: [] },
        ],
      },
    ],
  })
  expect(summary).toMatchObject({
    panes: [
      {
        series: [
          {
            points: 4,
            first: { value: 5 },
            last: { value: 7 },
            lowest: { value: 5 },
            highest: { value: 9 },
          },
          { label: "Empty", points: 0 },
        ],
      },
    ],
  })
})
