/**
 * Runs one whole round of the search on made-up days, of which it is known what they hold.
 * A search that sends rules on from days without any edge more often than it says may not
 * run, and one that finds nothing where an edge was planted is of no use.
 *
 * `worthless`: real days that lost their direction, with the real spread and the real fee
 * (`factory/planted-days.ts`). Nothing earns there, and most rules lose the cost of a trade,
 * so this world is kinder to a bar than it looks.
 * `free`: the same with next to no spread and without a fee. Every rule earns nothing on average and not
 * less, which is the hardest world that still has no edge. Both bars have to hold here.
 * `planted`: worthless days on which one rule earns a known number of cents.
 */
import type { MarketBars } from "../backtest"
import {
  costFreeMarkets,
  daysWithEdge,
  worthlessMarkets,
} from "../factory/planted-days"
import type { FeeSchedule, PriceBand } from "../market"
import { BOT_REACTION } from "../rule"
import type { Rule } from "../rule"
import { PRICE_ONE } from "../units"
import type { Price } from "../units"
import { boughtBits, scorerOf } from "./score"
import { looksOf } from "./looks"
import { cutsOf, variantsOf } from "./plan"
import type { SearchPlan } from "./plan"
import { newRound, roundSteps, survivorsOf } from "./round"
import type { RoundState } from "./round"
import { overlapOf } from "./together"
import { fromRule } from "./translate"

export type World =
  | { kind: "worthless" }
  | { kind: "free" }
  | { kind: "planted"; rule: Rule; edge: Price }

const NO_FEE: FeeSchedule = { kind: "quadratic", multiplier: 0 }
/** Every whole price unit exists, so that the middle of a quote is a price. */
const ANY_PRICE: PriceBand[] = [{ from: 0, to: PRICE_ONE, step: 1 }]

function worldOf(
  markets: readonly MarketBars[],
  world: World,
  seed: number
): MarketBars[] {
  switch (world.kind) {
    case "worthless":
      return worthlessMarkets(markets, undefined, seed)
    case "free":
      return costFreeMarkets(markets, seed)
    case "planted":
      return daysWithEdge(
        {
          rule: world.rule,
          reaction: BOT_REACTION,
          dataset: { id: "trial", version: "trial", lockedFrom: Infinity },
          markets,
          locked: false,
          tried: 1,
        },
        world.edge,
        seed
      )
  }
}

export interface Trial {
  scored: number
  bar: number
  effective: number
  /** The best t-value of all rules. */
  best: number
  /** Why rules stopped at the replay and at the check. */
  problems: string[]
  /** Rules above the first bar, and how many were sent on from each tier. */
  passed: number
  stands: number
  replayed: number
  checked: number
  survived: number
  /**
   * In a planted world: whether a rule with at least half of the planted trades, or made of
   * them by half, was there. Above the first bar, and among the survivors.
   */
  foundByScore: boolean
  found: boolean
}

/**
 * @param markets Of all days of the plan, the search and the check.
 * @param triesBefore How many tries stand behind the search already.
 */
export async function trialOf(
  plan: SearchPlan,
  laneId: string,
  markets: readonly MarketBars[],
  world: World,
  seed: number,
  triesBefore = 0
): Promise<Trial> {
  const lane = plan.lanes.find(({ id }) => id === laneId)
  if (!lane) throw new Error(`The plan has no lane ${laneId}.`)
  const made = worldOf(markets, world, seed)
  const settings =
    world.kind === "free" ? { fees: NO_FEE, bands: ANY_PRICE } : {}
  const open = ({ from, to }: { from: number; to: number }) => {
    const looks = looksOf(
      made.filter(({ closeTs }) => closeTs > from && closeTs <= to),
      settings
    )
    return { looks, scorer: scorerOf(looks) }
  }
  const { looks, scorer } = open(plan.search)
  const cuts = cutsOf(looks, plan)
  const variants = variantsOf({ ...plan, seed }, lane, cuts)
  const steps = roundSteps(
    {
      ...{ plan, lane, cuts, variants, looks, scorer, triesBefore },
      ledger: { hashes: new Set(), prints: new Set() },
      checkedBefore: [],
      openCheck: () => Promise.resolve(open(plan.check)),
    },
    newRound(1, plan, lane, 0, variants.length)
  )
  while (await steps.step());
  const state = steps.state()

  const planted = world.kind === "planted" ? fromRule(world.rule) : null
  const truth =
    planted && typeof planted !== "string"
      ? boughtBits(looks, scorer.trades(planted))
      : null
  const isIt = ({ rule }: RoundState["kept"][number]): boolean =>
    truth !== null &&
    overlapOf(truth, boughtBits(looks, scorer.trades(rule))) >= 0.5
  const survivors = survivorsOf(state)
  return {
    scored: state.scored,
    bar: state.bar?.t ?? 0,
    effective: state.bar?.effective ?? 0,
    best: state.kept[0]?.t ?? 0,
    problems: [...state.replays, ...state.checks].flatMap(
      ({ problem }) => problem ?? []
    ),
    passed: state.passed,
    stands: state.stands.length,
    replayed: state.replays.filter(({ problem }) => problem === null).length,
    checked: state.checks.length,
    survived: survivors.length,
    foundByScore: state.kept.slice(0, state.passed).some(isIt),
    found: survivors.some(isIt),
  }
}
