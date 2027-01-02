/**
 * The engine `dice`: ideas that are drawn by chance, without a model. It is the control of all other engines. Whoever
 * thinks has to find more than this (`engines.ts`). The same seed gives the same ideas.
 *
 * It draws what the search looks at (`../search/variables`) and cuts it at a place among the values themselves, so that it
 * needs no data to draw.
 */
import { createRandom } from "../math/random"
import { SEARCH_VARIABLES } from "../search/variables"
import type { SearchVariable } from "../search/variables"
import { sha256 } from "../strategy/sha256"
import type { IdeaCard } from "./answers"
import { LOOP } from "./settings"

const TENTHS = [1, 2, 3] as const
const ENDS = ["highest", "lowest"] as const
const HOLDS = [
  { words: "held to the result", key: "to the result" },
  { words: "sold after 60 seconds", key: "a minute" },
  { words: "sold after 180 seconds", key: "three minutes" },
] as const
/** An hour, a day or a yes and no has no highest tenth. */
const isCut = ({ unit }: SearchVariable): boolean =>
  !["hour", "day", "flag"].includes(unit)
const MARKETS_A_DAY = 96

export const seedOf = (name: string): number =>
  Number.parseInt(sha256(name).slice(0, 8), 16)

export function drawIdeas(seed: number, count: number): IdeaCard[] {
  const random = createRandom(seed)
  const pick = <T>(all: readonly T[]): T => {
    const one = all[Math.floor(random.uniform() * all.length)]
    if (one === undefined) throw new Error("There is nothing to draw from.")
    return one
  }
  const condition = (variable: SearchVariable) => {
    const back = variable.lookbacks ? pick(variable.lookbacks) : null
    const [end, tenths] = [pick(ENDS), pick(TENTHS)]
    const over = back === null ? "" : ` in ${back.toString()} min`
    return {
      share: tenths / 10,
      words: `${variable.words}${over}: among the ${end} ${tenths.toString()} tenths`,
      key: `${variable.id}${over} ${end} ${tenths.toString()}0%`,
    }
  }
  return Array.from({ length: count }, (): IdeaCard => {
    const first = pick(SEARCH_VARIABLES.filter(isCut))
    // Two cuts of one variable could shut each other out.
    const others = SEARCH_VARIABLES.filter((one) => isCut(one) && one !== first)
    const conditions = (
      pick([1, 2]) === 1 ? [first] : [first, pick(others)]
    ).map(condition)
    const when = conditions.map(({ words }) => words).join("; and ")
    const hold = pick(HOLDS)
    const share = conditions.reduce((all, one) => all * one.share, 1)
    return {
      mechanism:
        "None: the rule was drawn by chance. It measures how often a rule without a thought passes.",
      payer: "nobody known",
      footprint: when,
      prediction: `Bought once in a market at the offer when this holds, and ${hold.words}, it makes more than 1 cent a contract after fees. ${when}.`,
      killTest:
        "Replay it on the days of the search, with the cuts taken from those days, at the offer and with the fee.",
      killIf:
        "It makes less than 1 cent a contract after fees, or less than its error times 1.645.",
      data: ["minute bars of btc-15m"],
      opens: "Nothing by itself.",
      ...{ paysCents: 1, tradesADay: MARKETS_A_DAY * share, testDays: 28 },
      chance: LOOP.prior.passed / LOOP.prior.tried,
      key: [
        "nobody known",
        conditions
          .map(({ key }) => key)
          .sort()
          .join(" and "),
        "btc-15m",
        hold.key,
      ].join(" | "),
    }
  })
}
