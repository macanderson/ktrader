/**
 * What it costs a bot to follow the market, and how fast it is, by its last whole minute.
 * The bot measures it (`apps/bot/src/change-meter.ts`), puts it into its status, and
 * `bot_delays` shows it. Nothing is decided from it.
 */
import type { TimeOf } from "./order-delay"

export interface EngineSpeed {
  /** The minute that it is about: its first moment, and how long it was. */
  sinceTs: number
  forMs: number
  /** Events about the bot's markets. A rule that follows every change counts each change of a book and each trade. */
  events: number
  /** Times that the bot let its rules decide. */
  looks: number
  /** Events that had no look of their own, because a newer one came before it: `events` less those that a look began with. */
  joined: number
  /** Looks at which a rule wanted to buy and the cap of its pace held it back. */
  capped: number
  /** From the oldest event that a look answers, as it came in, until the rules had decided. Null when nothing was measured. */
  eventToDecision: TimeOf | null
  /** From that decision until the order was handed to the place to trade. */
  decisionToOrder: TimeOf | null
  /** The share of the time that the bot's thread was at work, between 0 and 1. Bots that share the thread say the same. */
  threadBusy: number
  /** Processors that the whole process used, as 0.35 of one. */
  cpu: number
  /** Memory of the whole process, in bytes. */
  memory: number
}
