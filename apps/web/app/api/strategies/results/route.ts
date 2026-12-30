import type { BotSide } from "../../../bot/side"
import { readStrategyResults } from "../../../strategies/load"
import { route } from "../../../../server/http"
import { botTools } from "../../bot/tools"

/** What `bodyHash` makes. */
const HASH = /^[\w:-]{16,100}$/

/**
 * What is known about every strategy that a bot trades, with `bot=paper` or `bot=real`,
 * or about the one with this `hash`. Null stands for a strategy that nothing is known
 * about.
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
      value: { results: await readStrategyResults({ paper, real }, which) },
    }
  }
)
