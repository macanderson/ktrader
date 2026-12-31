/** The address of the list of bots, as the pages reach it. Nothing here rejects. */
import { askServer } from "../bot/client"
import type { Reply } from "../bot/store"
import type { BotListChange, ListAnswer } from "./api"

export const BOTS_PATH = "/api/bots"

/** `send` is the browser's `fetch`, or a stand-in for it in a test. */
export const changeList = (
  send: typeof fetch,
  change: BotListChange
): Promise<Reply<ListAnswer>> =>
  askServer(send, BOTS_PATH, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(change),
  })
