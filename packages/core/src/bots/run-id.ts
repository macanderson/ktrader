/**
 * The id of a run: `m` for money or `r` for paper, when it began, and which bot of the
 * list it is. Every order and every line of the signal log carries the id of its run, so
 * whoever has one of them knows the bot, and nothing has to be stored about it twice.
 *
 * The two bots from before there was a list put no bot into it: `m` or `r` says which.
 * No dash: `newClientId` puts dashes between the run and the rest of an order's id.
 */
import type { RunMode } from "../orders"
import { BOT_ID_LENGTH, isBotId } from "./list"

/** `m` or `r`, and a moment in base 36, which has 8 characters until the year 2059. */
const LETTER_AND_TIME = 9
/** An id at least this long ends with a bot. Queries use it: see `listRuns` in `@ktrader/db`. */
export const NAMED_RUN_LENGTH = LETTER_AND_TIME + BOT_ID_LENGTH

/** @param botId of a bot that was made for the list. */
export const newRunId = (
  isRealMoney: boolean,
  startedTs: number,
  botId?: string
): string => `${isRealMoney ? "m" : "r"}${startedTs.toString(36)}${botId ?? ""}`

/**
 * Whether the id is of a run in the real-money half of a bot: `newRunId` begins those with
 * `m`. For a run of which only the id is left, as in `deleted_runs`.
 */
export const isMoneyRunId = (id: string): boolean => id.startsWith("m")

/** The id on the list of the bot that a run belongs to. The bot on paper is also the one that trades on the demo exchange. */
export function botOfRun(run: { id: string; mode: RunMode }): string {
  const named = run.id.slice(-BOT_ID_LENGTH)
  return run.id.length >= NAMED_RUN_LENGTH && isBotId(named)
    ? named
    : run.mode === "live"
      ? "real"
      : "paper"
}
