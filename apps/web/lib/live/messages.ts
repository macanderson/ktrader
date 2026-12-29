/** What the page and its worker say to each other. */
import type { Alert, Desk, ParentOrder, Rule } from "@ktrader/core"
import type { TurnReading } from "@ktrader/core/sim/turn-reading"
import type { Settings } from "./settings"

export type ToWorker =
  /** The first message. */
  | {
      type: "start"
      /** Address of the server. */
      origin: string
      /** Run on made-up prices, without a server or a network. */
      practice: boolean
      settings: Settings
      visible: boolean
    }
  | { type: "settings"; settings: Settings }
  /** Whether anyone can see the page. */
  | { type: "visible"; visible: boolean }
  /** The rule whose view of the current 15-minute contract the page shows. Null for none. */
  | { type: "follow"; rule: Rule | null }

/** From the worker. A part that is missing has not changed. */
export interface Update {
  desk?: Desk
  alerts?: Alert[]
  /** Oldest first. One that has grown since comes again with the same id. */
  orders?: ParentOrder[]
  /** What the rule that is followed would do right now. Null when it has nothing to say about the current contract. */
  call?: TurnReading | null
  /** The server says that the owner's session has ended. Nothing more will come from it. */
  signedOut?: true
}
