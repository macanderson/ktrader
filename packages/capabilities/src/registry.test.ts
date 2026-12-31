import { RESULT_SIGN_SAYS } from "@ktrader/core/watch/result-sign"
import { expect, it } from "vitest"

import { chartSummary } from "./chart"
import { CAPABILITIES, isChange, listAll, NAMES } from "./registry"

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
  "job_run",
  "rule_commit",
  "rule_delete",
  "strategy_delete",
  "strategy_restore",
  "backtest_look",
  "candidate_write",
  "experiment_register",
  "experiment_record_result",
  "coding_start",
  "coding_send",
  "coding_stop",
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
