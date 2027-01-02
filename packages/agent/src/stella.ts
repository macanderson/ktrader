/**
 * Stella over HTTP. `stella-serve` runs the loop of a turn and holds no key and no tool:
 * it asks for each model answer and each tool call on the event stream, and gets them
 * posted back. The token never appears in an error.
 */
import { setTimeout as sleep } from "node:timers/promises"

import { saidWithout } from "./refusal"
import { readEvents } from "./sse"
import type { CompletionResult, Frame, ToolOutput, TurnRequest } from "./wire"

/** The panel shows its message, so the message says K Agent, the name that people know (ADR 0017). */
export class StellaError extends Error {
  override readonly name = "StellaError"
  constructor(
    message: string,
    /** Null when it could not be reached at all. */
    readonly status: number | null
  ) {
    super(message)
  }
}

export interface Stella {
  start(turn: TurnRequest, signal: AbortSignal): Promise<string>
  /** Every frame once, in order, over as many connections as it takes. */
  frames(turn: string, signal: AbortSignal): AsyncGenerator<Frame>
  answerModel(
    turn: string,
    request: string,
    answer: { result: CompletionResult } | { problem: string }
  ): Promise<void>
  answerTool(turn: string, request: string, output: ToolOutput): Promise<void>
  cancel(turn: string): Promise<void>
}

/** Stella keeps a turn for 30 seconds without a reader. */
const RECONNECTS = 5
/** Nobody waits longer than this for the end of a turn that is over. Without a reader Stella drops it by itself. */
const CANCEL_MS = 5_000

export function connectStella({
  url,
  token,
  fetch: send = fetch,
  cancelMs = CANCEL_MS,
}: {
  url: string
  token: string
  fetch?: typeof fetch
  cancelMs?: number
}): Stella {
  const base = url.replace(/\/+$/, "")

  async function call(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    signal?: AbortSignal
  ): Promise<Response> {
    let answer: Response
    try {
      answer = await send(`${base}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body !== undefined && { "content-type": "application/json" }),
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        ...(signal && { signal }),
        redirect: "error",
      })
    } catch {
      signal?.throwIfAborted()
      throw new StellaError("K Agent could not be reached.", null)
    }
    if (answer.ok) return answer
    const said = await answer.text().catch(() => "")
    throw new StellaError(
      `K Agent answered ${answer.status}: ${saidWithout(token, said)}`,
      answer.status
    )
  }

  /** Posts an answer. A 404 or 409 means that Stella no longer waits for it. */
  async function post(path: string, body: unknown): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        await (await call("POST", path, body)).body?.cancel()
        return
      } catch (error) {
        if (!(error instanceof StellaError)) throw error
        if (error.status === 404 || error.status === 409) return
        const passes = error.status === null || error.status >= 500
        if (!passes || attempt === 4) throw error
        await sleep(200 * 2 ** attempt)
      }
    }
  }

  const at = (turn: string, what: string): string =>
    `/v1/turns/${encodeURIComponent(turn)}/${what}`

  return {
    async start(turn, signal) {
      const answer = await call("POST", "/v1/turns", turn, signal)
      const { turn_id: id } = (await answer.json()) as { turn_id?: unknown }
      if (typeof id !== "string")
        throw new StellaError("K Agent started a turn without an id.", 200)
      return id
    },

    async *frames(turn, signal) {
      let seen = 0
      for (let failed = 0; ;) {
        try {
          const answer = await call(
            "GET",
            at(turn, `events?after=${seen}`),
            undefined,
            signal
          )
          if (!answer.body)
            throw new StellaError("K Agent sent no stream.", null)
          for await (const { data } of readEvents(answer.body, signal)) {
            const frame = JSON.parse(data) as
              Frame | { type: "replay_truncated" }
            if (frame.type === "replay_truncated")
              throw new StellaError("K Agent no longer has the turn.", 410)
            if (frame.seq <= seen) continue
            seen = frame.seq
            failed = 0
            yield frame
            if (frame.type === "turn_complete") return
          }
        } catch (error) {
          signal.throwIfAborted()
          // 409: the reader before is still being let go of.
          const status = error instanceof StellaError ? error.status : null
          if (status !== null && status < 500 && status !== 409) throw error
        }
        if (++failed > RECONNECTS)
          throw new StellaError("The connection to K Agent was lost.", null)
        await sleep(200 * 2 ** failed, undefined, { signal })
      }
    },

    answerModel: (turn, request, answer) =>
      post(at(turn, "provider-result"), {
        request_id: request,
        ...("result" in answer
          ? { status: "ok", result: answer.result }
          : {
              status: "error",
              // `turn.ts` has tried again already, so Stella does not.
              error: { kind: "terminal", message: answer.problem },
            }),
      }),

    answerTool: (turn, request, output) =>
      post(at(turn, "tool-result"), { request_id: request, output }),

    async cancel(turn) {
      const answer = await call(
        "POST",
        at(turn, "cancel"),
        {},
        AbortSignal.timeout(cancelMs)
      )
      await answer.body?.cancel()
    },
  }
}
