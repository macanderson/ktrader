import { askedSide } from "../../../bot/side"
import { isObject, route } from "../../../../server/http"

import { saveOwnPrice } from "../service"
import { botTools } from "../tools"

/** Writes down what the owner paid for one contract that they bought by hand. No order is placed here, and the bot does not read it. */
export const POST = route(
  { feature: "practice_bot", changes: true, body: isObject },
  async ({ viewer, query, body }) =>
    saveOwnPrice(await botTools(askedSide(query), viewer), body)
)
