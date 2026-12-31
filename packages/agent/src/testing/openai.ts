/** A stand-in for a provider with OpenAI's API: answers that a test wrote, streamed as OpenRouter streams them. */
import { brokenStream } from "./broken"

export type Said =
  | {
      text?: string
      calls?: { name: string; input: object | string }[]
      /** Null: the provider does not say what it cost. */
      cost?: number | null
      thoughts?: object[]
      /** What it thought, in the way of DeepSeek. */
      thought?: string
      /** Why it stopped, when that is not the usual reason. */
      finish?: string
      /** The connection is lost before it says why it stopped. */
      breaksOff?: true
    }
  | { status: number; message?: string }

export interface FakeOpenAi {
  fetch: typeof fetch
  /** What it was asked, in order. */
  asked: AskedOfOpenAi[]
  /** Where each request went, and how. */
  sent: { url: string; init: RequestInit }[]
}
export interface AskedOfOpenAi extends Record<string, unknown> {
  model: string
  messages: Record<string, unknown>[]
}

export function fakeOpenAi(
  answer: (asked: AskedOfOpenAi, count: number) => Said
): FakeOpenAi {
  const asked: FakeOpenAi["asked"] = []
  const sent: FakeOpenAi["sent"] = []
  let calls = 0
  return {
    asked,
    sent,
    fetch: (url, init = {}) => {
      const body = JSON.parse(init.body as string) as AskedOfOpenAi
      asked.push(body)
      sent.push({ url: url as string, init })
      const said = answer(body, asked.length)
      if ("status" in said)
        return Promise.resolve(
          Response.json(
            { error: { message: said.message ?? "No." } },
            { status: said.status, headers: { "retry-after": "0" } }
          )
        )
      const lines: object[] = []
      const delta = (value: object): void => {
        lines.push({ choices: [{ delta: value }] })
      }
      for (const thought of said.thoughts ?? [])
        delta({ reasoning_details: [thought] })
      if (said.thought) delta({ reasoning_content: said.thought })
      for (const word of (said.text ?? "").split(/(?<= )/))
        if (word) delta({ content: word })
      for (const [index, { name, input }] of (said.calls ?? []).entries()) {
        const json = typeof input === "string" ? input : JSON.stringify(input)
        const half = Math.ceil(json.length / 2)
        const id = `call-${++calls}`
        delta({
          tool_calls: [{ index, id, function: { name, arguments: "" } }],
        })
        for (const part of [json.slice(0, half), json.slice(half)])
          delta({ tool_calls: [{ index, function: { arguments: part } }] })
      }
      const written = (all: readonly object[]): string =>
        `: OPENROUTER PROCESSING\n\n${all
          .map((line) => `data: ${JSON.stringify(line)}\n\n`)
          .join("")}`
      if (said.breaksOff)
        return Promise.resolve(new Response(brokenStream(written(lines))))
      lines.push({
        choices: [
          {
            delta: {},
            finish_reason: said.finish ?? (said.calls ? "tool_calls" : "stop"),
          },
        ],
      })
      lines.push({
        choices: [],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 10,
          ...(said.cost !== null && { cost: said.cost ?? 0.001 }),
          prompt_tokens_details: { cached_tokens: 40 },
        },
      })
      return Promise.resolve(new Response(`${written(lines)}data: [DONE]\n\n`))
    },
  }
}
