/** The bot's live log: plain sentences about what it looked at, what it did and what went wrong. */

export type ActivityKind =
  /** One turn of the rule: what it saw, and why it bought or did not. */
  | "minute"
  /** An order that was sent, refused, filled or ended, and the result of its market. */
  | "order"
  /** The bot itself: starts, stops, prices, storage. */
  | "bot"

export interface ActivityLine {
  /** Never used twice, so that a line that is saved again is not listed twice. */
  id: string
  ts: number
  level: "info" | "warn" | "error"
  kind: ActivityKind
  /** The market it is about, if any. */
  ticker: string | null
  text: string
}
