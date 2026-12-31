/** What the Bot page is given and what it can be asked to do. */
import { type SendCommand } from "@/app/bot/actions"
import type { BotHistory, BotReading, LogCheck } from "@/app/bot/api"
import type { ScoreBook } from "@/app/strategies/picked"
import type { ClassEdge, TradedLine } from "@/app/trading/model"
import type { DeleteRunHandler } from "@/components/views/delete-run"

import type { SaveOwnPrice } from "./decisions"

/** The part of `Trading` that the page is about. */
export interface Traded {
  contracts: readonly { lines: readonly TradedLine[] }[]
  classes: readonly ClassEdge[]
  gone: readonly string[]
  scores: ScoreBook
}

export interface BotData {
  /** The bot's commands and its last status. */
  reading: BotReading
  /** Orders, the signal log and the commands so far. Null until they have been read. */
  history: BotHistory | null
  /** Why the history could not be read. Null when it was, or while it is on its way. */
  historyProblem: string | null
  /** The last chain check of the signal log. Null until one has been made. */
  check: LogCheck | null
  /** What both bots trade against their tests. Null until it has been read. */
  trading: Traded | null
}

/** What the page can be asked to do. The view itself changes nothing. */
export interface BotHandlers {
  onCommand: SendCommand
  /** Reads the signal log again and proves its chain, from the newest checkpoint on or from the first line. */
  onCheck: (from: "checkpoint" | "start") => void
  /** Lists the orders of another run. */
  onRun: (runId: string) => void
  /** Adds older orders of the run. */
  onOlder: () => void
  /** Writes down what the owner paid when they bought by hand. */
  onOwnPrice: SaveOwnPrice
  /** Deletes a whole run on paper. */
  onDeleteRun: DeleteRunHandler
}

export interface BotBusy {
  check: boolean
  older: boolean
  run: boolean
}
