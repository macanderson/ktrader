/** The server of the Bot page, as the page reaches it. Nothing here rejects. */
import { EVERY_CONTRACT, searchWith } from "@ktrader/kalshi/contract-choice"

import { PATHS } from "./api"
import type { Accounts, BotActivity, OwnTradeList, Refusal } from "./api"
import { withBot } from "./side"
import type { DeskApi, Reply } from "./store"

const isRefusal = (answer: unknown): answer is Refusal =>
  typeof answer === "object" &&
  answer !== null &&
  "error" in answer &&
  typeof answer.error === "string" &&
  "reason" in answer &&
  typeof answer.reason === "string"

/** Asks one address of the server. Never rejects. */
export async function askServer<T>(
  send: typeof fetch,
  path: string,
  init: RequestInit
): Promise<Reply<T>> {
  let response: Response
  try {
    response = await send(path, { cache: "no-store", ...init })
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

/** What both accounts are worth. */
export const readAccounts = (send: typeof fetch): Promise<Reply<Accounts>> =>
  askServer(send, PATHS.accounts, {})

/** The live log of a bot. */
export const readActivity = (
  send: typeof fetch,
  bot: string
): Promise<Reply<BotActivity>> =>
  askServer(send, withBot(PATHS.activity, bot), {})

/** Everything it asks is about this bot of the list. `send` is the browser's `fetch`, or a stand-in for it in a test. */
export function createApi(send: typeof fetch, bot: string): DeskApi {
  const ask = <T>(path: string, init: RequestInit): Promise<Reply<T>> =>
    askServer(send, withBot(path, bot), init)
  const post = <T>(path: string, body: unknown): Promise<Reply<T>> =>
    ask(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
  return {
    reading: () => ask(PATHS.reading, {}),
    history({ check, run, before, choice = EVERY_CONTRACT }) {
      const asked = searchWith(new URLSearchParams(), choice)
      if (check) asked.set("check", check === "all" ? "all" : "1")
      if (run !== null) asked.set("run", run)
      if (before !== null) asked.set("before", before)
      const query = asked.toString()
      return ask(query === "" ? PATHS.history : `${PATHS.history}?${query}`, {})
    },
    command: (command) => post(PATHS.commands, command),
    ownPrice: (price) => post<OwnTradeList>(PATHS.ownTrades, price),
    deleteRun: (runId) => post(PATHS.deleteRun, { runId }),
  }
}
