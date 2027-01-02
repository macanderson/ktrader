/** How the odds of a package get into what a rule sees, and what is said when there are none. */
import type { LiveView } from "@ktrader/core/live/engine"
import { numbersOf } from "@ktrader/core/pricing/nightly"
import type { Rule } from "@ktrader/core"

import { inputNews } from "./inputs"
import { reasonOf, sentence } from "./log"
import type { Log } from "./log"
import type { SeenOdds } from "./package-odds"

/** Marks a view whose odds are those of a package. */
export interface PackageView {
  isOfPackage?: true
}

const NO_ODDS = { model: null, blended: null, minuteTs: null }
const NOBODY_TO_ASK: SeenOdds = {
  ...NO_ODDS,
  problem:
    "This bot cannot ask a package of contract types for odds, so the strategy buys nothing.",
}

/** An error here would end the look, and with it that of the bot's other strategies. */
function asked(ask: () => SeenOdds): SeenOdds {
  try {
    return ask()
  } catch (error) {
    const problem = `The package of contract types cannot be asked for odds. ${sentence(reasonOf(error))}`
    return { ...NO_ODDS, problem }
  }
}

/**
 * A contract with the odds of a package in place of the engine's. Nothing that says what
 * the engine's odds rest on is left: those are other odds.
 */
export function withPackageOdds(
  found: LiveView,
  rule: Pick<Rule, "entry">,
  oddsOf: ((view: LiveView, modelVersion: string) => SeenOdds) | undefined,
  problems: PackageProblems
): LiveView & PackageView {
  const { entry } = rule
  const modelVersion = entry.kind === "edge" ? (entry.modelVersion ?? "") : ""
  const odds = asked(() => oddsOf?.(found, modelVersion) ?? NOBODY_TO_ASK)
  const { model, blended, minuteTs } = odds
  problems.set(found.spec.seriesTicker, modelVersion, odds.problem, found.ts)
  return {
    ...found,
    ...{ model, blended, minuteTs, basis: null },
    ...{ nightTs: null, indexDelayMs: null, indexTs: null, minuteAgeMs: null },
    isOfPackage: true,
  }
}

/** Why the strategies of one run that go by a package have no odds. The log hears of each once an hour, and when it is over. */
export class PackageProblems {
  /** By series and model. */
  private readonly known = new Map<
    string,
    { problem: string | null; tell: ReturnType<typeof inputNews> }
  >()

  constructor(private readonly log: Log) {}

  clear(): void {
    this.known.clear()
  }

  set(
    series: string,
    modelVersion: string,
    problem: string | null,
    now: number
  ): void {
    const key = `${series} ${modelVersion}`
    const one = this.known.get(key) ?? {
      problem,
      tell: inputNews(this.log, `The odds of the package for ${series}`),
    }
    this.known.set(key, one)
    one.problem = problem
    one.tell(problem, now)
  }

  /** Why nothing at all is bought: every strategy of the run goes by a package, and none has odds. Null when that is not so. */
  ofAll(rules: readonly Rule[]): string | null {
    const problems = [...this.known.values()].map(({ problem }) => problem)
    return problems.length > 0 &&
      problems.every((problem) => problem !== null) &&
      rules.every((rule) => numbersOf(rule) === "package")
      ? [...new Set(problems)].join(" ")
      : null
  }
}
