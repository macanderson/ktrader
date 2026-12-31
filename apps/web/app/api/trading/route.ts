import { route } from "../../../server/http"
import { contractWith } from "../../trading/contracts"
import { readContract, readTrading } from "../../trading/load"
import { botTools } from "../bot/tools"

/**
 * What both bots trade and what it brought: every contract type, or with
 * `contract=btc-updown-15` that one and its newest trades.
 */
export const GET = route(
  { feature: "practice_bot" },
  async ({ viewer, query }) => {
    const bots = {
      paper: await botTools("paper", viewer),
      real: await botTools("real", viewer),
    }
    const id = query.get("contract")
    if (id === null) return { ok: true, value: await readTrading(bots) }
    const facts = contractWith(id)
    if (facts === null)
      return {
        ok: false,
        status: 404,
        refusal: {
          reason: "not_found",
          error: "There is no contract type with this name.",
        },
      }
    return { ok: true, value: await readContract(bots, facts) }
  }
)
