/**
 * What /api/start answers with: the things that are needed once and that only
 * the server can get. A part that failed there is missing, and the page works
 * without it.
 */
import type { CalendarEvent } from "@ktrader/core"
import type { Learned } from "@ktrader/core/learning/trust"
import type { NightlyNumbers } from "@ktrader/core/pricing/nightly"
import type { MinuteClose } from "@ktrader/core/pricing/volatility"

export interface StartData {
  /** Bitcoin at the end of every minute of the last two days, oldest first. */
  closes?: MinuteClose[]
  /** What results have taught about our own odds, by series. */
  learned?: Record<string, Learned>
  /** The newest nights of every coin, for a followed rule whose odds go by them. */
  nightly?: NightlyNumbers
  events?: CalendarEvent[]
}
