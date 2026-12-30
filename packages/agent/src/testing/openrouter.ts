/** A stand-in for OpenRouter: answers that a test wrote, streamed as OpenRouter streams them. */

export type Said =
  | {
      text?: string
      calls?: { name: string; input: object | string }[]
      cost?: number
      thoughts?: object[]
    }
  | { status: number }

export interface FakeOpenRouter {
  fetch: typeof fetch
  /** What it was asked, in order. */
  asked: { model: string; messages: Record<string, unknown>[] }[]
}

export function fakeOpenRouter(
  answer: (
    asked: { model: string; messages: Record<string, unknown>[] },
    count: number
  ) => Said
): FakeOpenRouter {
  const asked: FakeOpenRouter["asked"] = []
  let calls = 0
  return {
    asked,
    fetch: (_url, init) => {
      const body = JSON.parse(init?.body as string) as (typeof asked)[number]
      asked.push(body)
      const said = answer(body, asked.length)
      if ("status" in said)
        return Promise.resolve(new Response("{}", { status: said.status }))
      const lines: object[] = []
      const delta = (value: object): void => {
        lines.push({ choices: [{ delta: value }] })
      }
      for (const thought of said.thoughts ?? [])
        delta({ reasoning_details: [thought] })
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
      lines.push({
        choices: [
          { delta: {}, finish_reason: said.calls ? "tool_calls" : "stop" },
        ],
      })
      lines.push({
        choices: [],
        usage: {
          prompt_tokens: 100,
          completion_tokens: 10,
          cost: said.cost ?? 0.001,
          prompt_tokens_details: { cached_tokens: 40 },
        },
      })
      return Promise.resolve(
        new Response(
          `: OPENROUTER PROCESSING\n\n${lines
            .map((line) => `data: ${JSON.stringify(line)}\n\n`)
            .join("")}data: [DONE]\n\n`
        )
      )
    },
  }
}
