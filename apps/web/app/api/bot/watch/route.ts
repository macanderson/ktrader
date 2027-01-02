import { botIdOf } from "@ktrader/db"
import { readWatchStanding } from "@ktrader/live/gap-sign-standing"

import { route } from "../../../../server/http"
import { yes } from "../service"
import { onAskedBot } from "../tools"

/**
 * How the signs of the watch stand for one bot, as `watch_read` tells it: the gap signs,
 * which read the markets and no bot, and of the signs on results and odds those of the bot.
 * Left out are a sign that its strategy cannot have, and one whose strategy has given no
 * signal for a month: `watch_read` names both. The same goes for the sign on its signals a day. The watch is about the owner's bots, so this is
 * the super user's alone.
 */
export const GET = route({ feature: "system" }, ({ viewer, query }) =>
  onAskedBot(query, viewer, async ({ store, viewer: asked, now }) => {
    const { resultSigns, onTrial, ...standing } = await readWatchStanding(
      store,
      0,
      now()
    )
    return yes({
      ...standing,
      onTrial: {
        ...onTrial,
        signalDays: onTrial.signalDays.filter(
          ({ bot, stage }) => bot === botIdOf(asked) && stage !== "idle"
        ),
      },
      resultSigns: resultSigns.filter(
        ({ bot, stage }) =>
          bot === botIdOf(asked) && stage !== "cannot" && stage !== "idle"
      ),
    })
  })
)
