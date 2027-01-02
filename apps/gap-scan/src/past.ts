/**
 * What every group on the declared lines really paid, once its contracts are settled. The proof
 * of a relation is its rules. This is the test of whether those rules were read right.
 */
import type { Price } from "@ktrader/core"
import type { Group, Line } from "@ktrader/core/gap-scan/line"

import { type ListedEvent, type ListedMarket, linesFrom } from "./rules/lines"

export interface PastEvent extends ListedEvent {
  markets: ListedMarket[]
  /** What YES of each contract paid. */
  paid: Map<string, Price>
}

interface FamilyResult {
  lines: number
  contracts: number
  groups: number
  wrong: number
}

export interface PastCheck {
  families: Record<string, FamilyResult>
  /** Each group that paid less than its floor, in words. */
  wrong: string[]
}

const ONE = 10_000

/** Every group of a line, each once, found as if every contract were for nothing. */
function* groupsOf(line: Line): Generator<Group> {
  for (const at of line.contracts.keys())
    for (const group of line.cheapWith(at, () => 0))
      if (group.picks[0]?.at === at) yield group
}

export function checkPast(events: readonly PastEvent[]): PastCheck {
  const paid = new Map(events.flatMap((event) => [...event.paid]))
  const families: Record<string, FamilyResult> = {}
  const wrong: string[] = []
  for (const { line } of linesFrom(events).lines) {
    const { family } = line.rules
    for (const group of groupsOf(line)) {
      const key = `${family} ${group.relation} ${group.certainty}`
      const of = (families[key] ??= {
        lines: 0,
        contracts: 0,
        groups: 0,
        wrong: 0,
      })
      of.groups++
      const legs = group.picks.map(({ at, side }) => {
        const ticker = line.contracts[at]?.ticker ?? ""
        const yes = paid.get(ticker) ?? 0
        return { ticker, side, pays: side === "yes" ? yes : ONE - yes }
      })
      const sum = legs.reduce((all, { pays }) => all + pays, 0)
      if (sum >= group.floor * ONE) continue
      of.wrong++
      wrong.push(
        `${key}: ${legs.map(({ ticker, side, pays }) => `${side.toUpperCase()} ${ticker} paid ${String(pays / ONE)}`).join(", ")}, and not ${String(group.floor)} together`
      )
    }
    for (const [key, of] of Object.entries(families))
      if (key.startsWith(`${family} `)) {
        of.lines++
        of.contracts += line.contracts.length
      }
  }
  return { families, wrong }
}
