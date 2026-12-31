import { expect, it } from "vitest"

import { askModel } from "./ask"
import type { Provider } from "./provider"
import { fakeOpenAi, type Said } from "./testing/openai"
import { AT_OPENROUTER } from "./testing/provider"
import type { Message } from "./wire"

const start: Message[] = [
  { role: "system", content: "Rules." },
  { role: "user", content: "Is the bot on?" },
]

function model(answers: Said[], over: Partial<Provider> = {}) {
  const fake = fakeOpenAi((_, count) => answers[count - 1] ?? { text: "Yes." })
  const ask = askModel({
    provider: { ...AT_OPENROUTER, ...over },
    key: "made-up-key",
    fetch: fake.fetch,
  })
  return {
    ...fake,
    ask: (messages = start) =>
      ask(
        { messages, max_output_tokens: 16_000 },
        { text: () => undefined, signal: new AbortController().signal }
      ),
  }
}

it("asks OpenRouter for the effort, the cost and a provider that keeps nothing", async () => {
  const { ask, asked, sent } = model([{ text: "On.", cost: 0.004 }])
  expect(await ask()).toMatchObject({ text: "On.", costUsd: 0.004 })
  expect(sent[0]?.url).toBe("https://openrouter.ai/api/v1/chat/completions")
  expect(sent[0]?.init.redirect).toBe("error")
  expect(asked[0]).toMatchObject({
    model: "maker/model",
    max_tokens: 16_000,
    reasoning: { effort: "medium" },
    usage: { include: true },
    provider: { data_collection: "deny", require_parameters: true },
    messages: [
      { role: "system", content: [{ cache_control: { type: "ephemeral" } }] },
      { role: "user", content: "Is the bot on?" },
    ],
  })
})

it("tells any other provider only what all of them know", async () => {
  const { ask, asked, sent } = model([{ text: "On.", cost: null }], {
    endpoint: "https://api.example.com/v1",
  })
  expect(await ask()).toMatchObject({ costUsd: null })
  expect(sent[0]?.url).toBe("https://api.example.com/v1/chat/completions")
  expect(asked[0]).toEqual({
    model: "maker/model",
    stream: true,
    max_tokens: 16_000,
    stream_options: { include_usage: true },
    reasoning_effort: "medium",
    messages: start,
  })
})

it("uses the name that OpenAI's own models want", async () => {
  const { ask, asked } = model([], { endpoint: "https://api.openai.com/v1" })
  await ask()
  expect(asked[0]).toMatchObject({ max_completion_tokens: 16_000 })
  expect(asked[0]).not.toHaveProperty("max_tokens")
})

it.each([AT_OPENROUTER.endpoint, "https://api.example.com/v1"])(
  "sends no effort when none is set, to %s",
  async (endpoint) => {
    const { ask, asked } = model([], { endpoint, effort: null })
    await ask()
    expect(asked[0]).not.toHaveProperty("reasoning")
    expect(asked[0]).not.toHaveProperty("reasoning_effort")
  }
)

it("gives the model its thoughts back, in the way they came", async () => {
  const thought = { index: 0, type: "reasoning.text" }
  const { ask, asked } = model([
    {
      calls: [{ name: "bot_status", input: {} }],
      thoughts: [
        { ...thought, text: "Let me " },
        { ...thought, text: "look.", signature: "s" },
      ],
      thought: "Look first.",
    },
  ])
  const { tool_calls } = await ask()
  await ask([...start, { role: "assistant", content: "", tool_calls }])
  expect(asked[1]?.messages.at(-1)).toMatchObject({
    reasoning_details: [{ ...thought, text: "Let me look.", signature: "s" }],
    reasoning_content: "Look first.",
  })
})

it("knows an answer that broke off from one that never began, by what it cost", async () => {
  const { ask } = model([{ text: "The bot is", breaksOff: true }])
  await expect(ask()).rejects.toMatchObject({ kind: "down", cost: null })
  const never = model([{ status: 503 }])
  await expect(never.ask()).rejects.toMatchObject({ kind: "down", cost: 0 })
})

// What a tool does with no input can be something else than what the model was about to ask for.
it.each(["length", "content_filter"])(
  "does not take a call that was cut off by %s, also when its input looks whole",
  async (finish) => {
    for (const input of ["", '{"side":"paper"}']) {
      const { ask } = model([{ calls: [{ name: "bot_stop", input }], finish }])
      await expect(ask()).rejects.toMatchObject({ kind: "unfit", cost: 0.001 })
    }
  }
)
