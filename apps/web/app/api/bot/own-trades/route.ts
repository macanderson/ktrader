import { isObject, route } from "../../../../server/http"

import { saveOwnPrice } from "../service"
import { onAskedBot } from "../tools"

/** Writes down what the owner paid for one contract that they bought by hand. No order is placed here, and the bot does not read it. */
export const POST = route(
  { feature: "practice_bot", changes: true, body: isObject },
  ({ viewer, query, body }) =>
    onAskedBot(query, viewer, (tools) => saveOwnPrice(tools, body))
)
