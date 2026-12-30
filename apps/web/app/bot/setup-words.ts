/**
 * What "Our best setup" is and does, in words: for its card on the Bot page
 * (`best-setup.tsx`) and for the agent's `bot_status`.
 */
import {
  type BotControl,
  knowsMoney,
  knowsOpenEnds,
  knowsShares,
  type RiskLimits,
} from "@ktrader/core"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { DEFAULT_MONEY, followsEdge, PAPER_LIMITS } from "@ktrader/core/money"
import {
  bestFor,
  bodyHash,
  type CatalogVersion,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { dollars } from "@ktrader/ui/lib/format"

import type { BotReading } from "./api"
import { boundsSentence, followsSentence, sizingSentence } from "./money"
import { isArmed } from "./reading"
import { releaseNews } from "./release"
import { lossWords, NEW_ACCOUNT_OPENS } from "./words"

export const START = dollars(DEFAULT_MONEY.bankroll, 0)

/** Whether these settings are those of a first start. What the account is worth is not part of it: every trade changes that. */
function isFirstStart({ money, limits }: BotControl): boolean {
  if (money === null) return false
  const { sizing, minTrade, maxTrade, shares = {} } = money
  const first = DEFAULT_MONEY.sizing
  return (
    sizing.kind === "kelly" &&
    first.kind === "kelly" &&
    sizing.fraction === first.fraction &&
    minTrade === DEFAULT_MONEY.minTrade &&
    maxTrade === DEFAULT_MONEY.maxTrade &&
    Object.keys(shares).length === 0 &&
    followsEdge(money) &&
    Object.entries(PAPER_LIMITS).every(
      ([name, limit]) =>
        limit !== null || limits[name as keyof RiskLimits] === null
    )
  )
}

/**
 * Whether the bot is on with exactly this setup. A run that keeps the sizes of an older
 * bot is not. One that only waits to make room for a new account does not count: its
 * status names another account than the commands do.
 */
const runs = (
  { control, status }: BotReading,
  { hash }: CatalogVersion,
  now: number
): boolean =>
  isArmed(control, now) &&
  control.plan?.kind === "rule" &&
  !control.plan.counted &&
  bodyHash(control.plan.rule) === hash &&
  isFirstStart(control) &&
  !(
    status?.oldSizes === true &&
    status.paperOpenedTs === control.money?.openedTs
  )

export interface SetupWords {
  version: CatalogVersion
  /** What it is, a sentence each. */
  lines: string[]
  /** What a newer bot would do better, and what to press first. Null when there is nothing. */
  newer: string | null
  /** Whether the bot can read what the button writes. The server refuses it for an older one. */
  canStart: boolean
}

/**
 * What the card says. Null when it has nothing to offer: with real money, away from
 * paper, while nobody can read what the bot was told, and once this setup runs.
 */
export function setupWords(
  reading: BotReading,
  now: number,
  best = bestFor(reading.status)
): SetupWords | null {
  const { side, control, controlProblem, status, release } = reading
  if (side !== "paper" || control.mode !== "paper") return null
  if (controlProblem === "unreachable") return null
  if (best === null || runs(reading, best.version, now)) return null
  const { version, better } = best
  const { entry } = version.rule
  const follows = knowsShares(status)
  const gains = [
    ...(better === null ? [] : [`trades "${versionName(better)}"`]),
    ...(follows
      ? []
      : ["buys parts of a contract and follows what its own trades make"]),
  ]
  const canMove = (releaseNews(release, now)?.button ?? null) !== null
  const canStart = knowsMoney(status) && knowsOpenEnds(status)
  const news = canStart
    ? gains.length === 0
      ? null
      : `A newer version of the bot ${gains.join(", and ")}.`
    : "The bot on your server is too old for this setup."
  const first = canMove
    ? 'Press "Move both bots" first, and start over after that.'
    : canStart
      ? "It is not ready on your server yet."
      : "Update the bot on its server first."
  return {
    version,
    lines: [
      `It opens a new paper account with ${START}.`,
      sizingSentence(DEFAULT_MONEY.sizing),
      ...(follows ? [followsSentence(DEFAULT_MONEY)] : []),
      `${boundsSentence(DEFAULT_MONEY)} ${lossWords(DEFAULT_MONEY, PAPER_LIMITS)} It trades until you stop it.`,
      ...(entry.kind === "edge" && entry.numbers !== undefined
        ? [
            "It buys nothing until the first nightly numbers are there, and begins by itself then.",
          ]
        : []),
      paperRunStart(control) === null
        ? "It takes the place of the paper account on this page. The trade record stays."
        : "It ends the paper run, which cannot be taken up again. The trade record stays.",
      NEW_ACCOUNT_OPENS,
    ],
    newer: news && `${news} ${first}`,
    canStart,
  }
}
