import type { BotSide } from "../../../bot/side"
import { readStrategyResult } from "../../../strategies/load"
import { route } from "../../../../server/http"
import { botTools } from "../../bot/tools"

/** What `bodyHash` makes. */
const HASH = /^[\w:-]{16,100}$/

/**
 * What is known about one strategy: the one that a bot trades with `bot=paper` or
 * `bot=real`, or the one with this `hash`. The value is null when nothing is known.
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) => {
    const bot = query.get("bot")
    const hash = query.get("hash")
    const which: { bot: BotSide } | { hash: string } | null =
      bot === "paper" || bot === "real"
        ? { bot }
        : hash !== null && HASH.test(hash)
          ? { hash }
          : null
    if (which === null)
      return {
        ok: false,
        status: 400,
        refusal: {
          reason: "bad_request",
          error: "The server could not read this request. Load the page again.",
        },
      }
    const [paper, real] = [
      await botTools("paper", viewer),
      await botTools("real", viewer),
    ]
    return {
      ok: true,
      value: { result: await readStrategyResult({ paper, real }, which) },
    }
  }
)
