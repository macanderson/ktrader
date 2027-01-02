import { loadCalendar } from "@ktrader/feeds/calendar/load"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { createMinuteHistory } from "@ktrader/live/history"
import { createNightlyReader } from "@ktrader/live/nightly-numbers"
import { readLearned } from "@ktrader/live/trust"

import { route } from "../../../server/http"
import { systemDocuments } from "../../../server/storage"

import { createStart } from "./start"

export const maxDuration = 30

/** Kept, because it remembers the nights that it has read. */
let readNightly: ReturnType<typeof createNightlyReader> | null = null

const readStart = createStart({
  history: createMinuteHistory(new KalshiRest()),
  calendar: (now) => loadCalendar({ now, contact: process.env.SOURCE_CONTACT }),
  nightly: async () => {
    readNightly ??= createNightlyReader(systemDocuments())
    return (await readNightly()).numbers
  },
  learned: () => readLearned(systemDocuments()),
  settings: process.env,
})

/** What the engine in the browser needs before the first price. */
export const GET = route({ feature: "live" }, async () => ({
  ok: true,
  value: await readStart(Date.now()),
}))
