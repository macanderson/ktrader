/** A stand-in for Anthropic: answers that a test wrote, streamed as its API streams them. */
import { brokenStream } from "./broken"

export type ClaudeSaid =
  | {
      text?: string
      thinking?: string
      calls?: { name: string; input: object }[]
      /** What a tool of Anthropic's own brought, as whole blocks. They come before the text. */
      brought?: ({ type: string } & Record<string, unknown>)[]
      searches?: number
      stop?: string
      usage?: {
        read?: number
        cached?: number
        intoCache?: number
        written?: number
      }
      /** The connection is lost before it says why it stopped. */
      breaksOff?: true
    }
  | { status: number; message?: string }

interface Block extends Record<string, unknown> {
  type: string
}
export interface AskedOfClaude extends Record<string, unknown> {
  model: string
  system?: Block[]
  messages: { role: string; content: string | Block[] }[]
}

export interface FakeAnthropic {
  fetch: typeof fetch
  /** What it was asked, in order. */
  asked: AskedOfClaude[]
  /** Where each request went, and how. */
  sent: { url: string; init: RequestInit }[]
}

export function fakeAnthropic(
  answer: (asked: AskedOfClaude, count: number) => ClaudeSaid,
  /** What the list of models holds. */
  models: object[] = []
): FakeAnthropic {
  const asked: AskedOfClaude[] = []
  const sent: FakeAnthropic["sent"] = []
  let calls = 0
  return {
    asked,
    sent,
    fetch: (url, init = {}) => {
      sent.push({ url: url as string, init })
      if (init.method?.toUpperCase() !== "POST")
        return Promise.resolve(
          Response.json({
            data: models,
            has_more: false,
            first_id: null,
            last_id: null,
          })
        )
      const body = JSON.parse(init.body as string) as AskedOfClaude
      asked.push(body)
      const said = answer(body, asked.length)
      if ("status" in said)
        return Promise.resolve(
          Response.json(
            {
              type: "error",
              error: {
                type: "invalid_request_error",
                message: said.message ?? "No.",
              },
            },
            { status: said.status, headers: { "retry-after": "0" } }
          )
        )
      const { thinking, text, calls: made = [], usage = {} } = said
      const blocks: { start: Block; deltas: object[] }[] = []
      if (thinking !== undefined)
        blocks.push({
          start: { type: "thinking", thinking: "", signature: "" },
          deltas: [
            { type: "thinking_delta", thinking },
            { type: "signature_delta", signature: `signed ${asked.length}` },
          ],
        })
      for (const start of said.brought ?? []) blocks.push({ start, deltas: [] })
      if (text !== undefined)
        blocks.push({
          start: { type: "text", text: "", citations: null },
          deltas: text
            .split(/(?<= )/)
            .map((word) => ({ type: "text_delta", text: word })),
        })
      for (const { name, input } of made) {
        const json = JSON.stringify(input)
        const half = Math.ceil(json.length / 2)
        blocks.push({
          start: { type: "tool_use", id: `toolu_${++calls}`, name, input: {} },
          deltas: [json.slice(0, half), json.slice(half)].map((part) => ({
            type: "input_json_delta",
            partial_json: part,
          })),
        })
      }
      const events: Block[] = [
        {
          type: "message_start",
          message: {
            id: `msg_${asked.length}`,
            type: "message",
            role: "assistant",
            model: body.model,
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: {
              input_tokens: usage.read ?? 100,
              cache_read_input_tokens: usage.cached ?? 0,
              cache_creation_input_tokens: usage.intoCache ?? 0,
              output_tokens: 1,
            },
          },
        },
        ...blocks.flatMap(({ start, deltas }, index) => [
          { type: "content_block_start", index, content_block: start },
          ...deltas.map((delta) => ({
            type: "content_block_delta",
            index,
            delta,
          })),
          { type: "content_block_stop", index },
        ]),
        {
          type: "message_delta",
          delta: {
            stop_reason:
              said.stop ?? (made.length > 0 ? "tool_use" : "end_turn"),
            stop_sequence: null,
          },
          usage: {
            output_tokens: usage.written ?? 10,
            ...(said.searches !== undefined && {
              server_tool_use: {
                web_search_requests: said.searches,
                web_fetch_requests: 0,
              },
            }),
          },
        },
        { type: "message_stop" },
      ]
      const written = (all: readonly Block[]): string =>
        all
          .map(
            (event) =>
              `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
          )
          .join("")
      return Promise.resolve(
        new Response(
          said.breaksOff
            ? brokenStream(written(events.slice(0, -2)))
            : written(events),
          { headers: { "content-type": "text/event-stream" } }
        )
      )
    },
  }
}
