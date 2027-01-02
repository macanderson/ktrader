/** All bots side by side: what the page and the capability `bots_compare` are told, and the words for it. */
import type { ListedBot } from "@ktrader/core/bots/list"
import type { Activity } from "@ktrader/core/records/activity"
import type {
  Alike,
  ComparedRun,
  Standing,
} from "@ktrader/core/records/bot-compare"
import { FEWEST_SHARED_DAYS } from "@ktrader/core/search/together"
import { COMPARE_DAYS, COMPARE_TRADES } from "@ktrader/core/strategy/compare"
import { decimal } from "@ktrader/ui/lib/format"

export const COMPARE_PATH = "/api/bots/compare"

export type ComparedBot = { bot: ListedBot; standing: Standing } & (
  | {
      result: ComparedRun
      /** When the run began that all of it is about: the newest of the bot. */
      startedTs: number
      did: Activity
    }
  /** It never ran. */
  | { result: null }
)

export interface ComparedBots {
  now: number
  /** How many bots have a trade that is over, those that were put away or left out included: the margins are for that many. */
  tries: number
  /** Those in use, in the order of `inTableOrder`. */
  bots: ComparedBot[]
  /** Paper bots that an agent was not given. Zero for a person. */
  leftOut: number
  /** Why some are missing, as a sentence. Null when none is. */
  problem: string | null
}

export const STANDING_WORDS: Record<Standing, string> = {
  makes: "Makes money",
  loses: "Loses money",
  too_early: "Too early to tell",
  no_trades: "No trades yet",
}

export const MARGIN_WORDS = `It is too early to tell until a bot has ${COMPARE_TRADES} trades on ${COMPARE_DAYS} days and its result for one contract is further from zero than its margin. Of many bots one always looks good by luck. So the margin grows with their number, also with those that you put away, until luck alone passes for any of them at most one time in 20.`

export const ALIKE_WORDS = `How alike its days are with those of the main paper bot. Near 1 both win and lose on the same days, so together they are one large bet. Near 0 they have nothing to do with each other. Below 0 one wins while the other loses. It takes ${FEWEST_SHARED_DAYS} days on which both traded.`

/** The four numbers that were once taken for each other, each with what it counts. */
export const ACTIVITY_WORDS = {
  checked: {
    label: "Minutes checked",
    explain:
      "How often the bot checked a market. It checks each one every minute, so one minute of two markets counts twice. Of a strategy that may buy at any second, only the checks that led to an order are counted.",
  },
  cheap: {
    label: "Minutes cheap enough",
    explain:
      "Checks that found a price worth buying at. The bot buys only when the edge is large enough, so most minutes end without an order.",
  },
  orders: {
    label: "Orders",
    explain: "Orders that were sent. Not every one finds somebody to buy from.",
  },
  contracts: {
    label: "Contracts",
    explain:
      "Contracts that were bought. One order can buy many of them, or none.",
  },
} as const satisfies Record<keyof Activity, { label: string; explain: string }>

/** "0.62", or how far it is from being known: "6 of 20 days". */
export const alikeWords = (alike: Alike): { value: string; note: string } =>
  alike.kind === "main"
    ? { value: "–", note: "Main bot" }
    : alike.kind === "too_early"
      ? {
          value: "Too early",
          note:
            alike.days < FEWEST_SHARED_DAYS
              ? `${alike.days} of ${FEWEST_SHARED_DAYS} days`
              : "Its days are all the same",
        }
      : {
          value: decimal(alike.value, 2),
          note: `${decimal(alike.low, 2)} to ${decimal(alike.high, 2)}`,
        }
