/**
 * Tells the owner when saving took so long that a bot lost orders over it (`lost_to_saves` in
 * `@ktrader/core/records/turn-counts`). The bot goes on and looks healthy meanwhile. One mail
 * a day for each bot, and none for the paper bots that try out strategies.
 */
import {
  countsForSide,
  inUse,
  isOldBot,
  OLD_BOTS,
} from "@ktrader/core/bots/list"
import { newYorkDay } from "@ktrader/core/time"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { ownerOfBot, readBotList, readBotStatus } from "@ktrader/db"

import type { OwnerNews } from "../owner-news"

/** A status that is older says nothing of today. The server remembers what it has sent. */
const TOLD_MS = 24 * 60 * 60_000

/** Names bots and days and no number: the answer of `/api/jobs/health` leaves the app. */
export async function readSavesNews(
  store: DocumentStore,
  viewer: Viewer,
  now: number
): Promise<OwnerNews[]> {
  const { bots } = (await readBotList(store, viewer)) ?? { bots: OLD_BOTS }
  const news = await Promise.all(
    inUse(bots)
      .filter(countsForSide)
      .map(async (bot): Promise<OwnerNews[]> => {
        const status = await readBotStatus(store, ownerOfBot(viewer, bot))
        const lost = status?.counts?.today.lost_to_saves ?? 0
        if (!status || lost === 0 || now - status.heartbeatTs >= TOLD_MS)
          return []
        const { heartbeatTs } = status
        const whose = !isOldBot(bot.id)
          ? `the bot "${bot.name}"`
          : bot.side === "real"
            ? "the bot with real money"
            : "the paper bot"
        return [
          {
            id: `saves-${bot.id}-${newYorkDay(heartbeatTs)}`,
            ts: heartbeatTs,
            title: `${whose} loses orders because saving takes too long`,
            text: `An order of ${whose} bought nothing today, because its time was over before it was saved. An order lives for three to four seconds. The Bot page counts such orders under "How fast it is". The bot goes on by itself. "What to do when an alarm goes off" in docs/operations.md says what to look at. This comes once a day at most.`,
          },
        ]
      })
  )
  return news.flat()
}
