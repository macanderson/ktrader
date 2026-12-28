/** What the page and its worker say to each other. */
import type { Alert, Desk, ParentOrder } from "@ktrader/core"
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

/** From the worker. A part that is missing has not changed. */
export interface Update {
  desk?: Desk
  alerts?: Alert[]
  /** Oldest first. One that has grown since comes again with the same id. */
  orders?: ParentOrder[]
  /** The server says that the owner's session has ended. Nothing more will come from it. */
  signedOut?: true
}
