/** What the Bot page is given and what it can be asked to do. */
import { type SendCommand } from "@/app/bot/actions"
import type { BotHistory, BotReading, LogCheck } from "@/app/bot/api"
import type { RunLedger } from "@/app/bots/api"
import type { ScoreBook } from "@/app/strategies/picked"
import type { ChangeList } from "@/components/bots/change"
import type { DeleteRunHandler } from "@/components/views/delete-run"

import type { SaveOwnPrice } from "./decisions"

export interface BotData {
  /** The bot's commands and its last status. */
  reading: BotReading
  /** Orders, the signal log and the commands so far. Null until they have been read. */
  history: BotHistory | null
  /** Why the history could not be read. Null when it was, or while it is on its way. */
  historyProblem: string | null
  /** The last chain check of the signal log. Null until one has been made. */
  check: LogCheck | null
  /** What the bot's newest run made, trade by trade, and the runs before it. Null until it has been read. */
  ledger: RunLedger | null
  /** Why the ledger could not be read. Null when it was, or while it is on its way. */
  ledgerProblem: string | null
  /** Of every strategy that can be picked. Null until they have been read. */
  scores: ScoreBook | null
  /** The strategies that the owner deleted, by `bodyHash`. None of them can be picked. Empty until they have been read. */
  gone: readonly string[]
}

/** What the page can be asked to do. The view itself changes nothing. */
export interface BotHandlers {
  onCommand: SendCommand
  /** Reads the signal log again and proves its chain, from the newest checkpoint on or from the first line. */
  onCheck: (from: "checkpoint" | "start") => void
  /** Shows the orders of another run in the history. */
  onRun: (runId: string) => void
  /** Adds older orders of the run. */
  onOlder: () => void
  /** Writes down what the owner paid when they bought by hand. */
  onOwnPrice: SaveOwnPrice
  /** Deletes a whole run on paper. */
  onDeleteRun: DeleteRunHandler
  /** Gives the bot another name, or puts it away. */
  onList: ChangeList
}

export interface BotBusy {
  check: boolean
  older: boolean
  run: boolean
}
