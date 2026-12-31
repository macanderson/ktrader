import { can, getDocuments, getViewer } from "@ktrader/db"
import { loadCalendar } from "@ktrader/feeds/calendar/load"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { createMinuteHistory } from "@ktrader/live/history"
import { createNightlyReader } from "@ktrader/live/nightly-numbers"
import { readLearned } from "@ktrader/live/trust"
import { connection } from "next/server"

import { requireOwner } from "../../owner"

import { createStart } from "./start"

export const maxDuration = 30

/** Kept, because it remembers the nights that it has read. */
let readNightly: ReturnType<typeof createNightlyReader> | null = null
const HEADERS = { "Cache-Control": "no-store" }

const readStart = createStart({
  history: createMinuteHistory(new KalshiRest()),
  calendar: (now) => loadCalendar({ now, contact: process.env.SOURCE_CONTACT }),
  nightly: async () => {
    readNightly ??= createNightlyReader(getDocuments())
    return (await readNightly()).numbers
  },
  learned: () => readLearned(getDocuments()),
  settings: process.env,
})

/** What the engine in the browser needs before the first price. */
export async function GET(): Promise<Response> {
  await connection()
  const stranger = await requireOwner()
  if (stranger) return stranger
  if (!can(await getViewer(), "live"))
    return new Response(null, { status: 403, headers: HEADERS })
  return Response.json(await readStart(Date.now()), { headers: HEADERS })
}
