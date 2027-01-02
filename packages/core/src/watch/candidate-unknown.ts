/**
 * What the bar of a candidate can be for somebody who does not know of every other one
 * whether it has earned its place. A bar falls with each idea that was found
 * (`candidateBar`), so the bar of one candidate says how others stand, and so does the
 * moment at which its wealth was enough. `packages/live/src/candidate-sealed.ts` asks this
 * for agents, who may not hear of a candidate on sealed markets.
 */
import type { CandidateFind, IsRepeat } from "./candidate-judge"

/** The fewest and the most ideas that can stand before a candidate: `found` of `ideasFoundBefore`. */
export interface IdeasRange {
  least: number
  most: number
}

/**
 * The most of these candidates that can each have been the first of its idea. Two that are
 * one idea cannot both be, so a group in which everybody repeats everybody has one at most.
 */
function mostIdeas(places: readonly number[], isRepeat: IsRepeat): number {
  const groups: number[][] = []
  for (const place of places) {
    const own = groups.find((group) =>
      group.every((other) => isRepeat(place, other))
    )
    if (own) own.push(place)
    else groups.push([place])
  }
  return groups.length
}

/**
 * The range holds what `ideasFoundBefore` says for every set of `unknown` ones that earned
 * their place, in whatever order (candidate-unknown.test.ts tries them all). It can be wider
 * than that, never narrower: a find that repeats an unknown one may be the first of its idea
 * or not, and here it is both.
 *
 * @param place The candidate whose bar is asked for. It is in neither list.
 * @param known The others that have earned their place for sure.
 * @param unknown The places of those that may have earned one.
 */
export function ideasFoundRange(
  place: number,
  known: readonly CandidateFind[],
  unknown: readonly number[],
  isRepeat: IsRepeat
): IdeasRange {
  const repeatsUnknown = (one: number): boolean =>
    unknown.some((other) => isRepeat(one, other))
  const sure = known.filter(
    (find) => find.isNew && !repeatsUnknown(find.place)
  ).length
  const unsure = known
    .map((find) => find.place)
    .filter((one) => repeatsUnknown(one))
  const isKnownRepeat = known.some((find) => isRepeat(place, find.place))
  const isRepeated = isKnownRepeat || repeatsUnknown(place)
  const all = sure + mostIdeas([...unsure, ...unknown], isRepeat)
  // `found` leaves out the idea that the candidate repeats. Without a known one of its idea,
  // it may also be that none of the unknown ones of its idea was found.
  const others = unknown.filter((one) => !isRepeat(place, one))
  return {
    least: Math.max(0, sure - (isRepeated ? 1 : 0)),
    most: !isRepeated
      ? all
      : isKnownRepeat
        ? Math.max(0, all - 1)
        : Math.max(all - 1, sure + mostIdeas([...unsure, ...others], isRepeat)),
  }
}
