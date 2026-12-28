/** The server of the Backtest page, as the page reaches it. Nothing here rejects. */
import { PATHS } from "./api"
import type { Refusal } from "./api"
import type { BacktestApi, Reply } from "./store"

const isRefusal = (answer: unknown): answer is Refusal =>
  typeof answer === "object" &&
  answer !== null &&
  "error" in answer &&
  typeof answer.error === "string" &&
  "reason" in answer &&
  typeof answer.reason === "string"

/** `send` is the browser's `fetch`, or a stand-in for it in a test. */
export function createApi(send: typeof fetch): BacktestApi {
  async function post<T>(path: string, body: unknown): Promise<Reply<T>> {
    let response: Response
    try {
      response = await send(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
    } catch {
      return { ok: false, refusal: "offline" }
    }
    const answer = (await response.json().catch(() => null)) as unknown
    if (response.ok && answer !== null) return { ok: true, value: answer as T }
    return {
      ok: false,
      refusal: isRefusal(answer)
        ? answer
        : {
            reason: "unreachable",
            error: `The server could not answer (${response.status}). Try again in a moment.`,
          },
    }
  }
  return {
    start: (request) => post(PATHS.runs, request),
    finish: (runId, request) => post(PATHS.result(runId), request),
    commit: (request) => post(PATHS.rules, request),
  }
}
