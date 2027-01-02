import { expect, it } from "vitest"

import { costWords, titleOf, topicOf } from "./sessions"

it("finds the topic in the words of a title, the same each time", () => {
  for (const [title, topic] of [
    ["Experiment room-in-wide-books-of-young-series", "research"],
    ["Is there an edge when the spread widens?", "research"],
    ["Let paper bots trade above 98 on Dogecoin", "strategies"],
    ["Recorder saves its clock error on the tape", "markets"],
    ["All recorded data to Parquet on S3 for ClickHouse", "markets"],
    ["Chat look: white bubbles, rendered markdown", "app"],
    ["Settings: add your own Kalshi API key", "account"],
    ["Account statements: deposits and withdrawals", "account"],
    ["How are both bots doing today?", "strategies"],
    ["Draw Bitcoin over the last 6 hours", "markets"],
    ["Hello there", "other"],
  ] as const)
    expect(topicOf(title), title).toBe(topic)
  expect(topicOf("Fix the footer", "app")).toBe("app")
})

it("makes a title out of the first message", () => {
  expect(titleOf("  How is\n the bot? ")).toBe("How is the bot?")
  const long = titleOf("word ".repeat(60))
  expect(long.length).toBeLessThanOrEqual(91)
  expect(long).toMatch(/word…$/)
  expect(titleOf("  ")).toBe("Conversation")
})

it("says when a cost is a guess", () => {
  expect(costWords(1234.5, true)).toBe("$1,234.50")
  expect(costWords(13.4745, false)).toBe("about $13.47")
  expect(costWords(0.002, true)).toBe("under $0.01")
  expect(costWords(0, true)).toBe("$0.00")
})
