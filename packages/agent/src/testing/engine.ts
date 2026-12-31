/**
 * A stand-in for `stella-serve`: a real server on this machine with the same addresses and
 * the simplest loop there is. It asks for an answer, runs the tool calls of it and asks
 * again until an answer has none.
 */
import { randomUUID } from "node:crypto"
import { createServer, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"

import type {
  CompletionResult,
  Message,
  ToolOutput,
  TurnRequest,
} from "../wire"

interface Turn {
  frames: string[]
  reader: ServerResponse | null
  waiting: Map<string, (answer: unknown) => void>
}

export interface FakeEngine {
  url: string
  token: string
  /** Every turn it was asked for. */
  turns: TurnRequest[]
  /** What each answer of a model was said to cost. It counts by this. */
  costs: number[]
  cancelled: number
  /** Drops the stream after so many frames, once. The caller has to come back. */
  dropAfter: number | null
  close(): Promise<void>
}

export async function fakeEngine(): Promise<FakeEngine> {
  const turns = new Map<string, Turn>()
  const token = "a-made-up-token"

  const push = (turn: Turn, frame: object): void => {
    const seq = turn.frames.length + 1
    const line = `id: ${seq}\ndata: ${JSON.stringify({ seq, ...frame })}\n\n`
    turn.frames.push(line)
    if (engine.dropAfter === seq) {
      engine.dropAfter = null
      turn.reader?.destroy()
      turn.reader = null
    }
    turn.reader?.write(line)
  }
  const ask = <T>(turn: Turn, frame: object): Promise<T> => {
    const request_id = randomUUID()
    return new Promise((resolve) => {
      turn.waiting.set(request_id, resolve as (answer: unknown) => void)
      push(turn, { ...frame, request_id })
    })
  }

  async function run(turn: Turn, request: TurnRequest): Promise<void> {
    const messages: Message[] = [...request.messages]
    const complete = (outcome: object): void => {
      push(turn, { type: "turn_complete", outcome })
      turn.reader?.end()
    }
    for (let step = 0; step < request.max_steps; step++) {
      const answer = await ask<{
        status: string
        result: CompletionResult
        error: { message: string }
      }>(turn, {
        type: "provider_request",
        provider_id: request.provider_id,
        role: "worker",
        request: {
          messages,
          tools: request.tools.map(({ schema }) => schema),
          max_output_tokens: request.engine.max_output_tokens,
        },
      })
      if (answer.status !== "ok") {
        complete({ status: "aborted", reason: answer.error.message })
        return
      }
      const { text, tool_calls, cost_usd } = answer.result
      engine.costs.push(cost_usd)
      if (tool_calls.length === 0) {
        complete({ status: "completed", text, cost_usd: 0 })
        return
      }
      const results = await Promise.all(
        tool_calls.map(async ({ call_id, name, input }) => ({
          call_id,
          output: (
            await ask<{ output: ToolOutput }>(turn, {
              type: "tool_request",
              name,
              input,
            })
          ).output,
        }))
      )
      messages.push(
        { role: "assistant", content: text, tool_calls },
        { role: "tool", tool_results: results }
      )
    }
    complete({ status: "aborted", reason: "too many steps" })
  }

  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const body = JSON.parse(
        Buffer.concat(chunks).toString() || "{}"
      ) as Record<string, unknown>
      const answer = (status: number, value: object): void => {
        response.writeHead(status, { "content-type": "application/json" })
        response.end(JSON.stringify(value))
      }
      if (request.headers.authorization !== `Bearer ${token}`)
        return answer(401, { error: "no" })
      const url = new URL(request.url ?? "/", "http://engine")
      const [, , , id = "", what] = url.pathname.split("/")
      if (!id) {
        const name = randomUUID()
        const turn: Turn = { frames: [], reader: null, waiting: new Map() }
        turns.set(name, turn)
        engine.turns.push(body as unknown as TurnRequest)
        answer(200, { turn_id: name })
        void run(turn, body as unknown as TurnRequest)
        return
      }
      const turn = turns.get(id)
      if (!turn) return answer(404, { error: "no such turn" })
      if (what === "events") {
        response.writeHead(200, { "content-type": "text/event-stream" })
        turn.reader = response
        for (const line of turn.frames.slice(
          Number(url.searchParams.get("after") ?? 0)
        ))
          response.write(line)
        return
      }
      if (what === "cancel") {
        engine.cancelled++
        turn.reader?.end()
        turns.delete(id)
        return answer(200, {})
      }
      const resolve = turn.waiting.get(String(body.request_id))
      if (!resolve) return answer(409, { error: "not waiting" })
      turn.waiting.delete(String(body.request_id))
      answer(200, {})
      resolve(body)
    })()
  })
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  )
  const engine: FakeEngine = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token,
    turns: [],
    costs: [],
    cancelled: 0,
    dropAfter: null,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
  return engine
}
