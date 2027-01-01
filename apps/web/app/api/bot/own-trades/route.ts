import { isObject, route } from "../../../../server/http"
import { recorded } from "../../../../server/record/account"

import { saveOwnPrice } from "../service"
import { onAskedBot } from "../tools"

/** Writes down what the owner paid for one contract that they bought by hand. No order is placed here, and the bot does not read it. */
export const POST = route(
  { feature: "practice_bot", changes: true, body: isObject },
  ({ viewer, query, body }) =>
    onAskedBot(query, viewer, (tools) => {
      const { ticker, side, price } = body
      return recorded(
        tools,
        "page",
        "own_price_save",
        { ticker, side, price },
        () => saveOwnPrice(tools, body)
      )
    })
)
