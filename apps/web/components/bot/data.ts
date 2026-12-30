/** What the Bot page is given and what it can be asked to do. */
import { type SendCommand } from "@/app/bot/actions"
import type {
  BotHistory,
  BotReading,
  LogCheck,
  SetupTests,
} from "@/app/bot/api"
import { type SaveOwnPrice } from "@/components/views/bot-live"
import type { DeleteRunHandler } from "@/components/views/delete-run"

export interface BotData {
  /** The bot's commands and its last status. */
  reading: BotReading
  /** Orders, the signal log and the commands so far. Null until they have been read. */
  history: BotHistory | null
  /** Why the history could not be read. Null when it was, or while it is on its way. */
  historyProblem: string | null
  /** The last chain check of the signal log. Null until one has been made. */
  check: LogCheck | null
  /** What the nightly tests made of our setups. Null when they could not be read. */
  setupTests: SetupTests | null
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
