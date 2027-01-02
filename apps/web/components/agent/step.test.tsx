import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import type { ToolStep } from "@/lib/agent/conversation"

import { ThinkingStep, ToolCall } from "./step"
import { Value } from "./value"

const step: ToolStep = {
  id: "1",
  title: "Read the journal",
  state: "done",
  input: '{"bot":"paper","days":3}',
  output: '{"note":"only inside"}',
  ms: 1_400,
}
const call = (over: Partial<ToolStep> = {}): string =>
  renderToStaticMarkup(<ToolCall step={{ ...step, ...over }} />)

it("is one line until it is opened: name, input, state and time", () => {
  const markup = call()
  expect(markup).toContain('aria-expanded="false"')
  for (const words of [
    "Read the journal",
    "bot paper, days 3",
    "Done",
    "1.4 s",
  ])
    expect(markup).toContain(words)
  expect(markup).not.toContain("only inside")
})

it("keeps a thought closed", () => {
  const markup = renderToStaticMarkup(
    <ThinkingStep
      text={`Look first. ${"x".repeat(200)}END`}
      isRunning={false}
    />
  )
  expect(markup).toContain('aria-expanded="false"')
  expect(markup).not.toContain("END")
})

it("says why a change was not made without being opened", () => {
  const markup = call({
    state: "failed",
    isChange: true,
    output: '"No money."',
  })
  expect(markup).toContain('aria-expanded="false"')
  expect(markup).toContain("No money.")
  expect(call({ state: "failed", output: '"No data."' })).not.toContain(
    "No data."
  )
})

it("says in words that nobody knows whether a change happened", () => {
  const markup = call({ state: "unknown", isChange: true, output: undefined })
  expect(markup).toContain("Outcome unknown")
  expect(markup).not.toContain("Failed")
  expect(markup).not.toContain("did not")
  expect(
    call({ state: "unknown", isChange: true, output: '"Look first."' })
  ).toContain("Look first.")
})

it("shows a step from before inputs were kept, with nothing to open", () => {
  const markup = renderToStaticMarkup(
    <ToolCall step={{ id: "1", title: "Read the watch", state: "done" }} />
  )
  expect(markup).toContain("Read the watch")
  expect(markup).not.toContain("<button")
})

it("lays a list of like items out as a table, and only its beginning", () => {
  const list = Array.from({ length: 5_000 }, (_, index) => ({
    coin: `coin-${index}`,
    price: index,
  }))
  const markup = renderToStaticMarkup(<Value value={{ list }} />)
  expect(markup.match(/<tr/g)).toHaveLength(21)
  expect(markup).toContain("figure")
  expect(markup).toContain("of 5000")
})

it("shortens a long text and offers the rest", () => {
  const markup = renderToStaticMarkup(<Value value={`${"a".repeat(500)}END`} />)
  expect(markup).toContain("Show all")
  expect(markup).not.toContain("END")
})
