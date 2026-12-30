import { RESULT_SIGN_SAYS } from "@ktrader/core/watch/result-sign"
import { expect, it } from "vitest"

import { chartSummary } from "./chart"
import { CAPABILITIES, isChange, listAll, NAMES, needsYes } from "./registry"

/** The changes that an agent can only ask for. A name leaves this list only by a decision of the owner. */
const NEED_A_YES = [
  "backtest_look",
  "rule_commit",
  "rule_delete",
  "candidate_write",
  "bot_clear_order",
  "bot_run_delete",
  "own_price_save",
  "job_run",
]
/** The changes that an agent makes itself, at once. */
const AT_ONCE = [
  "bot_start",
  "bot_stop",
  "bot_set_limits",
  "bot_set_money",
  "bot_start_paper_run",
  "bot_assign_strategy",
  "bot_assign_strategies",
  "bot_start_over",
  "bot_move",
  "settings_save",
]

it("keeps what was recorded behind the owner's yes, and leaves the bots to agents", () => {
  expect(NAMES.filter(needsYes)).toEqual(NEED_A_YES)
  expect(NAMES.filter((name) => isChange(name) && !needsYes(name))).toEqual(
    AT_ONCE
  )
  // A name that sounds like a change has to be one. A backtest reaches nothing that is there already.
  const CHANGES =
    /^(start|stop|set|save|assign|clear|move|commit|delete|run|look|write)$/
  for (const name of NAMES)
    if (name.split("_").some((word) => CHANGES.test(word)))
      expect(isChange(name), name).toBe(name !== "backtest_run")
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
})

it("tells a model which changes only ask, and which happen", () => {
  for (const name of NAMES.filter(isChange)) {
    const { description } = CAPABILITIES[name]
    if (needsYes(name)) expect(description, name).toMatch(/owner/i)
    else expect(description, name).not.toMatch(/asks the owner|approve/i)
  }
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
