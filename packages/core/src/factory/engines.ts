/**
 * What ideas start from (`ideas` tickets), and how often each engine gets its turn. An engine is a starting point and no
 * program: who works on its ticket is another question (`workers.ts`).
 *
 * THE SHARE FOLLOWS A SCORE THAT COMES IN DAYS: how many of its ideas got through their test and were not refuted by the
 * judge's words since, times how true its stated chances were. Profit would take months to tell two engines apart. The
 * judge's numbers are locked, so the words are all that anybody has of its readings. One that does not beat `dice`, rules
 * drawn by chance, keeps `LOOP.engineLeast`.
 */
import type { IdeaBody, RowOf } from "./ledger"
import { LOOP } from "./settings"

export interface Engine {
  /** With its version, as an idea names it. Another starting point is another version. */
  name: string
  needsModel: boolean
  /** What its author is told, and all that it is told. */
  start: string
}

/** The control: `dice.ts` draws its ideas. */
export const DICE = "dice@1"
/** Of ideas that came out of what was learned from another one. It gets no tickets of its own. */
export const CHILDREN = "children@1"

const engine = (name: string, start: string, needsModel = true): Engine => ({
  ...{ name: `${name}@1`, needsModel, start },
})
export const ENGINES: readonly Engine[] = [
  engine("papers", "New papers on markets like these: what one of them found."),
  engine("wall_street", "Who is forced to trade, when, and who knows it."),
  engine("payer", "A group of traders that loses steadily, and why it stays."),
  engine("outsider", "One method of another field, used here for once."),
  engine("surprise", "A sudden move beside calm moments that looked alike."),
  engine("disagree", "Two good forecasts of one thing that do not agree."),
  engine("losses", "What lost or missed trades have in common."),
  engine("dice", "Rules that are drawn by chance.", false),
]
export const engineNamed = (name: string | undefined): Engine | undefined =>
  ENGINES.find((one) => one.name === name)

type Idea = RowOf<"idea">
/** An idea whose test is over. One that sleeps has been tried and has not passed. */
const hasEnded = ({ state }: Idea): boolean =>
  state !== "new" && state !== "testing"
const hasPassed = ({ state }: Idea): boolean =>
  state !== "dead" && state !== "asleep"

/** The share of ideas that passed, from `LOOP.prior` on. */
export function passedOf(
  ideas: readonly Idea[],
  fits: (body: IdeaBody) => boolean
): number {
  const tried = ideas.filter((one) => hasEnded(one) && fits(one.body))
  return (
    (tried.filter(hasPassed).length + LOOP.prior.passed) /
    (tried.length + LOOP.prior.tried)
  )
}

/** From 0 on, more is better. Null while too few of its ideas have ended. */
export function scoreOf(name: string, ideas: readonly Idea[]): number | null {
  const ended = ideas.filter((one) => hasEnded(one) && one.body.engine === name)
  if (ended.length < LOOP.engineIdeas) return null
  const missed =
    ended.reduce(
      (sum, one) => sum + (one.body.chance - Number(hasPassed(one))) ** 2,
      0
    ) / ended.length
  return passedOf(ideas, ({ engine: by }) => by === name) * (1 - missed)
}

/** What each of these engines gets of the tickets for ideas. They come to 1. One that nobody knows yet counts as the middle one. */
export function sharesOf(
  engines: readonly Engine[],
  ideas: readonly Idea[]
): Map<string, number> {
  const scores = engines.map(({ name }) => scoreOf(name, ideas))
  const known = scores.flatMap((score) => score ?? []).sort((a, b) => a - b)
  const middle = known[Math.floor(known.length / 2)] ?? 1
  const chance = scoreOf(DICE, ideas)
  const isWorse = (at: number): boolean =>
    chance !== null &&
    engines[at]?.name !== DICE &&
    (scores[at] ?? Infinity) <= chance
  const weights = scores.map((score, at) =>
    isWorse(at) ? 0 : (score ?? middle)
  )
  const all = weights.reduce((sum, weight) => sum + weight, 0)
  // The least share of each comes first, and the rest goes by the score.
  const rest = Math.max(0, 1 - LOOP.engineLeast * engines.length)
  return new Map(
    engines.map(({ name }, at) => [
      name,
      all === 0
        ? 1 / engines.length
        : LOOP.engineLeast + (rest * (weights[at] ?? 0)) / all,
    ])
  )
}

/** Whose turn it is: the engine that is furthest behind its share. `had` names the engine of each ticket so far, the newest last. */
export function nextEngine(
  engines: readonly Engine[],
  ideas: readonly Idea[],
  had: readonly string[]
): Engine | null {
  const last = had
    .filter((name) => engines.some((one) => one.name === name))
    .slice(-LOOP.engineTickets)
  const shares = sharesOf(engines, ideas)
  const behind = ({ name }: Engine): number =>
    (shares.get(name) ?? 0) * (last.length + 1) -
    last.filter((one) => one === name).length
  return engines.reduce<Engine | null>(
    (best, one) => (best && behind(best) >= behind(one) ? best : one),
    null
  )
}
