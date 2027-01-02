/** The worker of the Backtest page. One run each: what it does is in `run.ts`. */
import "../no-eval"
import { PATHS } from "./api"
import type { DayView, Refusal } from "./api"
import type { FromWorker, ToWorker } from "./messages"
import { runTicket } from "./run"

/** The part of a worker's own scope that is used here. TypeScript only knows that of a page. */
interface WorkerScope {
  onmessage: (event: MessageEvent<ToWorker>) => void
  postMessage(message: FromWorker): void
}

const scope = globalThis as unknown as WorkerScope

const NO_ANSWER =
  "A day of the data could not be loaded. Check the connection and start the run again."

scope.onmessage = ({ data: { origin, ticket, account } }) => {
  const { run, dataset } = ticket

  /** A locked day is only handed out to the run that may see it, so that one says which run it is. */
  async function loadDay(day: DayView): Promise<Uint8Array> {
    const path = PATHS.shard(dataset.id, day.name, day.locked ? run.id : null)
    let response: Response
    try {
      response = await fetch(origin + path)
    } catch {
      throw new Error(NO_ANSWER)
    }
    if (response.ok) return new Uint8Array(await response.arrayBuffer())
    const refusal = (await response.json().catch(() => null)) as Refusal | null
    throw new Error(
      typeof refusal?.error === "string" ? refusal.error : NO_ANSWER
    )
  }

  void runTicket(ticket, account, {
    loadDay,
    post: (message) => scope.postMessage(message),
    checks: true,
  })
}
