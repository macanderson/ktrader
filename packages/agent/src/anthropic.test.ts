import { expect, it } from "vitest"

import type { ModelError } from "./answer"
import { listClaudes } from "./anthropic"
import { askModel } from "./ask"
import type { Provider } from "./provider"
import { type ClaudeSaid, fakeAnthropic } from "./testing/anthropic"
import { AT_ANTHROPIC } from "./testing/provider"
import type { CompletionRequest, Message } from "./wire"

// Made up for these tests. It opens nothing.
const KEY = "sk-ant-made-up-0123456789"

const start: Message[] = [
  { role: "system", content: "Rules." },
  { role: "user", content: "Is the bot on?" },
]
const tools = [
  {
    name: "bot_status",
    description: "Reads it.",
    input_schema: { type: "object" },
  },
]
const callsStatus: ClaudeSaid = {
  thinking: "Look first.",
  text: "One moment.",
  calls: [{ name: "bot_status", input: { side: "paper" } }],
}

function claude(
  answers: ClaudeSaid[],
  over: Partial<Provider> = {},
  thinks?: boolean
) {
  const fake = fakeAnthropic(
    (_, count) => answers[count - 1] ?? { text: "Yes." }
  )
  const pieces: string[] = []
  const model = askModel({
    provider: { ...AT_ANTHROPIC, ...over },
    key: KEY,
    fetch: fake.fetch,
    ...(thinks !== undefined && { thinks }),
  })
  return {
    ...fake,
    pieces,
    ask: (request: Partial<CompletionRequest> = {}) =>
      model(
        { messages: start, tools, max_output_tokens: 16_000, ...request },
        {
          text: (piece) => pieces.push(piece),
          signal: new AbortController().signal,
        }
      ),
  }
}
/** The turn after a first answer with a tool call, as Stella asks for it. */
const after = (text: string, calls: Message["tool_calls"] = []): Message[] => [
  ...start,
  { role: "assistant", content: text, tool_calls: calls },
  {
    role: "tool",
    tool_results: calls.map(({ call_id }) => ({
      call_id,
      output: { ok: { content: "It is on." } },
    })),
  },
]

it("asks Anthropic with the model and the effort, and streams the words", async () => {
  const { ask, asked, sent, pieces } = claude([
    {
      text: "The bot is on.",
      usage: { read: 100, cached: 1_000, written: 20 },
    },
  ])
  expect(await ask()).toEqual({
    text: "The bot is on.",
    tool_calls: [],
    finish_reason: "stop",
    model: "claude-opus-5-6",
    costUsd: expect.closeTo(0.001, 10) as number,
    usage: {
      input_tokens: 100,
      output_tokens: 20,
      cached_input_tokens: 1_000,
      reported: true,
    },
  })
  expect(pieces.join("")).toBe("The bot is on.")
  expect(asked[0]).toMatchObject({
    model: "claude-opus-5-6",
    max_tokens: 16_000,
    stream: true,
    thinking: { type: "adaptive" },
    output_config: { effort: "medium" },
    system: [{ text: "Rules.", cache_control: { type: "ephemeral" } }],
    messages: [
      {
        role: "user",
        content: [
          { text: "Is the bot on?", cache_control: { type: "ephemeral" } },
        ],
      },
    ],
    tools: [{ name: "bot_status" }],
  })
  expect(sent[0]?.url).toBe("https://api.anthropic.com/v1/messages")
  expect(sent[0]?.init.redirect).toBe("error")
  const headers = new Headers(sent[0]?.init.headers)
  expect(headers.get("authorization")).toBe(`Bearer ${KEY}`)
  expect(headers.get("x-api-key")).toBeNull()
})

it("sends nothing about effort or thinking to a model that has none", async () => {
  const { ask, asked } = claude([], { effort: null })
  await ask()
  expect(asked[0]).not.toHaveProperty("thinking")
  expect(asked[0]).not.toHaveProperty("output_config")
})

it("sends an effort without thinking to a model that only takes that", async () => {
  const { ask, asked } = claude([], {}, false)
  await ask()
  expect(asked[0]).not.toHaveProperty("thinking")
  expect(asked[0]).toMatchObject({ output_config: { effort: "medium" } })
})

it("speaks to another provider with this API, at its address and with the key in both places", async () => {
  const { ask, sent } = claude([], {
    endpoint: "https://api.example.com/claude",
  })
  await ask()
  expect(sent[0]?.url).toBe("https://api.example.com/claude/v1/messages")
  const headers = new Headers(sent[0]?.init.headers)
  expect(headers.get("x-api-key")).toBe(KEY)
  expect(headers.get("authorization")).toBe(`Bearer ${KEY}`)
})

it("gives an answer with its thoughts back exactly as it came", async () => {
  const { ask, asked } = claude([callsStatus])
  const first = await ask()
  expect(first).toMatchObject({
    text: "One moment.",
    finish_reason: "tool_calls",
    tool_calls: [{ name: "bot_status", input: { side: "paper" } }],
  })
  await ask({ messages: after(first.text, first.tool_calls) })
  expect(asked[1]?.messages[1]).toMatchObject({
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Look first.", signature: "signed 1" },
      { type: "text", text: "One moment." },
      { type: "tool_use", id: "toolu_1", input: { side: "paper" } },
    ],
  })
  expect(asked[1]?.messages[2]).toMatchObject({
    role: "user",
    content: [
      {
        type: "tool_result",
        tool_use_id: "toolu_1",
        content: "It is on.",
        cache_control: { type: "ephemeral" },
      },
    ],
  })
})

it("goes on without its thoughts when they are refused, once", async () => {
  const { ask, asked } = claude([
    callsStatus,
    { status: 400, message: "bound to a different conversation" },
    { text: "It is on." },
  ])
  const { text, tool_calls } = await ask()
  expect(await ask({ messages: after(text, tool_calls) })).toMatchObject({
    text: "It is on.",
  })
  expect(JSON.stringify(asked[1])).toContain("signed 1")
  expect(JSON.stringify(asked[2])).not.toContain("signed 1")
  expect(asked[2]?.messages[1]?.content).toMatchObject([
    { type: "text" },
    { type: "tool_use", id: "toolu_1" },
  ])
})

it("lets a conversation begin with the person, also when its beginning was cut off", async () => {
  const { ask, asked } = claude([])
  await ask({
    messages: [
      { role: "system", content: "Rules." },
      { role: "assistant", content: "It is on." },
      { role: "user", content: "Since when?" },
    ],
  })
  expect(asked[0]?.messages.map(({ role }) => role)).toEqual([
    "user",
    "assistant",
    "user",
  ])
})

it("tells the model which tool did not work", async () => {
  const { ask, asked } = claude([callsStatus])
  const { text, tool_calls } = await ask()
  const messages = after(text, tool_calls)
  messages[3] = {
    role: "tool",
    tool_results: [
      { call_id: "toolu_1", output: { error: { message: "No answer." } } },
    ],
  }
  await ask({ messages })
  expect(asked[1]?.messages[2]?.content).toMatchObject([
    { is_error: true, content: "Failed: No answer." },
  ])
})

it.each([
  ["a call that was cut off", { ...callsStatus, stop: "max_tokens" }, "unfit"],
  ["an empty answer", { text: " " }, "unfit"],
  ["a refusal", { text: "", stop: "refusal" }, "request"],
  [
    "a conversation that is too long",
    { text: "", stop: "model_context_window_exceeded" },
    "request",
  ],
  ["a wrong key", { status: 401 }, "key"],
  ["a request it does not take", { status: 400 }, "request"],
  ["a model that is not there", { status: 404 }, "request"],
  ["too many requests", { status: 429 }, "down"],
  ["an overload", { status: 529 }, "down"],
] satisfies [string, ClaudeSaid, ModelError["kind"]][])(
  "knows %s",
  async (_, said, kind) => {
    const { ask, asked } = claude([said])
    await expect(ask()).rejects.toMatchObject({ name: "ModelError", kind })
    expect(asked).toHaveLength(1)
  }
)

it("says how long to wait, and never repeats the key", async () => {
  const { ask } = claude([{ status: 429, message: `Too often with ${KEY}` }])
  await expect(ask()).rejects.toMatchObject({
    message: "claude-opus-5-6 answered 429: Too often with [hidden]",
    waitMs: 0,
  })
})

it("says nothing of an error that may hold the request", async () => {
  const model = askModel({
    provider: AT_ANTHROPIC,
    key: KEY,
    fetch: () => Promise.reject(new Error(`Could not send ${KEY}`)),
  })
  await expect(
    model(
      { messages: start },
      { text: () => undefined, signal: new AbortController().signal }
    )
  ).rejects.toThrow(/^The connection to claude-opus-5-6 broke\.$/)
})

it("knows an answer that broke off from one that never began, by what it cost", async () => {
  const { ask } = claude([{ text: "The bot is", breaksOff: true }])
  await expect(ask()).rejects.toMatchObject({ kind: "down", cost: null })
  const never = claude([{ status: 529 }])
  await expect(never.ask()).rejects.toMatchObject({ kind: "down", cost: 0 })
})

it("lists the models with what each can do", async () => {
  const yes = { supported: true }
  const no = { supported: false }
  const model = (
    id: string,
    created_at: string,
    effort: object,
    adaptive: object
  ) => ({
    type: "model",
    id,
    display_name: id.toUpperCase(),
    created_at,
    capabilities: { effort, thinking: { types: { adaptive } } },
  })
  const { fetch, sent } = fakeAnthropic(
    () => ({}),
    [
      model(
        "claude-older",
        "2025-10-01T00:00:00Z",
        {
          supported: false,
          low: no,
          medium: no,
          high: no,
          xhigh: null,
          max: no,
        },
        no
      ),
      model(
        "claude-newer",
        "2026-12-01T00:00:00Z",
        {
          supported: true,
          low: yes,
          medium: yes,
          high: yes,
          xhigh: null,
          max: yes,
        },
        yes
      ),
    ]
  )
  expect(
    await listClaudes({ key: KEY, endpoint: AT_ANTHROPIC.endpoint, fetch })
  ).toMatchObject([
    {
      id: "claude-newer",
      name: "CLAUDE-NEWER",
      efforts: ["low", "medium", "high", "max"],
      thinks: true,
    },
    { id: "claude-older", efforts: [], thinks: false },
  ])
  expect(sent[0]?.url).toContain("https://api.anthropic.com/v1/models")
})
