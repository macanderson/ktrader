/**
 * What the Backtest page says about the checks of a result: how far it can be
 * trusted, one answer for each question. Pure, so that every sentence is tested.
 * The numbers are the engine's (`runChecks`).
 */
import type { BacktestStats } from "@ktrader/core"
import { FEWEST_DAYS } from "@ktrader/core/sim/robust"
import type { Checks, OldSignals, WalkForward } from "@ktrader/core/sim/robust"
import type { CheckAnswer, CheckLine } from "@ktrader/ui/kit/check-list"
import { betweenEach, cents, delay, perContract } from "@ktrader/ui/lib/format"

/** A result that beats this share of the runs on luck alone is more than luck: the usual one in twenty. */
const SURE = 0.95
/** A rule that keeps less than this share of what it makes when its fills get harder leans on its fills. */
const KEPT = 0.5

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
]

const counted = (count: number, one: string, many: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

/** "made $0.023 a contract", or "lost $0.056 a contract". */
const madeEach = (net: number): string =>
  net < 0 ? `lost ${perContract(-net)}` : `made ${perContract(net)}`

/** The month of a day like "2026-12-29": "December 2026". */
const monthOf = (day: string): string => {
  const [year = "", month = ""] = day.split("-")
  return `${MONTHS[Number(month) - 1] ?? month} ${year}`
}

function luckLine({ luck, real }: Checks): CheckLine {
  const line = { id: "luck", name: "Luck in the results" }
  const { runs, beaten, held, qty, low, high } = luck
  if (held === 0 || runs === 0 || qty === 0)
    return {
      ...line,
      answer: "open",
      title: "No trade was held to its result",
      detail:
        "Every trade got out before its contract ended, so no result decided what the rule made. There is no luck of this kind to test.",
    }
  const beat = Math.round(beaten * runs)
  const all = runs.toLocaleString("en-US")
  // The worst and the best twentieth of the runs, for one contract.
  const [from, to] = [low / qty, high / qty]
  const detail = `Each run settles the trades again that were held to the result, ${held.toLocaleString("en-US")} of ${real.trades.toLocaleString("en-US")}, each as a fair bet at the price it paid: a contract bought at 60¢ wins 6 times in 10. On average such a run loses its fees and nothing else. In 9 of 10 runs a contract made ${betweenEach((from + to) / 2, (to - from) / 2)}. The rule ${madeEach(real.net)}.`
  if (beaten >= SURE)
    return {
      ...line,
      answer: "holds",
      title: `The rule beat ${beat.toLocaleString("en-US")} of ${all} runs on luck alone`,
      detail,
    }
  if (beaten >= 0.5)
    return {
      ...line,
      answer: "open",
      title: `The rule beat ${beat.toLocaleString("en-US")} of ${all} runs on luck alone, too few to rule luck out`,
      detail,
    }
  return {
    ...line,
    answer: "fails",
    title: `Luck alone did as well or better in ${(runs - beat).toLocaleString("en-US")} of ${all} runs`,
    detail,
  }
}

function oldSignalsLine(
  { days, stats }: OldSignals,
  real: BacktestStats
): CheckLine {
  const age = days === 1 ? "a day" : `${days} days`
  const line = { id: `old_signals_${days}`, name: `Signals ${age} old` }
  const how = `Each contract kept its prices and its result, and the rule read what was known ${age} earlier: the coin's moves, the large orders, and how far our odds stood from the price.`
  if (stats.trades === 0)
    return {
      ...line,
      answer: "open",
      title: "Without its signal the rule made no trade",
      detail: `${how} It found nothing to trade there, so this does not say where its money comes from.`,
    }
  const came = `${how} On those it ${madeEach(stats.net)} in ${counted(stats.trades, "trade", "trades")}`
  if (stats.net <= 0)
    return {
      ...line,
      answer: "holds",
      title: "Without its signal the rule made no money",
      detail: `${came}.${real.net > 0 ? " So what it makes comes from its signal, not from the way it trades." : ""}`,
    }
  // One day alone cannot say how far off its average is.
  const isSure = stats.days > 1 && stats.net > stats.margin
  const range =
    stats.days > 1
      ? `, ${betweenEach(stats.net, stats.margin)} to be 95% sure`
      : ""
  return isSure
    ? {
        ...line,
        answer: "fails",
        title: "Without its signal the rule still made money",
        detail: `${came}${range}. A signal that says nothing cannot earn that. It comes from the prices or from the way the test fills orders, and the result has it in it too.`,
      }
    : {
        ...line,
        answer: "open",
        title: "Without its signal the rule made a little, which can be chance",
        detail: `${came}${range}.`,
      }
}

/** How the months went, for a run that has more than one. */
function monthsWords({ blocks, profitable, worst }: WalkForward): string {
  if (!worst) return ""
  if (blocks.length === 1)
    return `Every trade fell into one month, ${monthOf(worst.from)}.`
  const made = Math.round(profitable * blocks.length)
  return `${made} of ${blocks.length} months made money. The one that made the least was ${monthOf(worst.from)}: it ${madeEach(worst.stats.net)} in ${counted(worst.stats.trades, "trade", "trades")}.`
}

function halvesLine({ months }: Checks): CheckLine {
  const line = { id: "halves", name: "Earlier half against later half" }
  const { earlier, later, holds } = months
  const byMonth = monthsWords(months)
  const sides = `In the earlier half of its days the rule ${madeEach(earlier.net)}. In the later half it ${madeEach(later.net)}.`
  switch (holds) {
    case "too_few":
      return {
        ...line,
        answer: "open",
        title: "Too few days to set one half against the other",
        detail:
          `Each half needs ${FEWEST_DAYS} days with a trade. The earlier half has ${earlier.days} and the later half has ${later.days}. ${byMonth}`.trim(),
      }
    case "yes":
      return {
        ...line,
        answer: "holds",
        title: "The later half did not fall behind the earlier half",
        detail: `${sides} ${byMonth}`.trim(),
      }
    case "weaker":
      return {
        ...line,
        answer: "open",
        title: "The later half made less than the earlier half",
        detail:
          `${sides} That is less by more than chance allows, and still a profit. ${byMonth}`.trim(),
      }
    case "no":
      return {
        ...line,
        answer: "fails",
        title: "The later half made no money",
        detail: `${sides} ${byMonth}`.trim(),
      }
  }
}

function newestLine({ fading, window }: Checks): CheckLine {
  const line = { id: "newest", name: `The newest ${window} days` }
  const { answer, recent, before } = fading
  const sides = `In the newest ${window} days the rule ${madeEach(recent.net)}. In the days before them it ${madeEach(before.net)}.`
  switch (answer) {
    case "too_few":
      return {
        ...line,
        answer: "open",
        title: `Too few days to set the newest ${window} against the days before them`,
        detail: `Each side needs ${FEWEST_DAYS} days with a trade. The newest ${window} days have ${recent.days} and the days before them have ${before.days}.`,
      }
    case "holding":
      return {
        ...line,
        answer: "holds",
        title: `The newest ${window} days did not fall behind`,
        detail: `${sides} They are not lower by more than chance allows.`,
      }
    case "fading":
      return {
        ...line,
        answer: "fails",
        title: `The newest ${window} days made less than the days before them`,
        detail: `${sides} That is lower by more than chance allows: the edge is fading.`,
      }
  }
}

/** A rule whose fills got harder: what it still makes, set against what it makes as it is. */
function harderLine(
  line: Pick<CheckLine, "id" | "name">,
  /** "With every order a second later", to begin a sentence with. */
  when: string,
  how: string,
  { net }: BacktestStats,
  real: BacktestStats
): CheckLine {
  const asItIs = `As it is, it ${madeEach(real.net)}.`
  if (net <= 0)
    return {
      ...line,
      answer: "fails",
      title: `${when} the rule made no money`,
      detail: `${how} ${asItIs}`,
    }
  // A rule that loses as it is has nothing to keep.
  if (real.net <= 0)
    return {
      ...line,
      answer: "holds",
      title: `${when} the rule made money`,
      detail: `${how} ${asItIs}`,
    }
  const kept = net / real.net
  // Rounded down, so that "less than half" never stands next to "50%".
  const share = Math.floor(kept * 100 + 1e-9)
  const detail = `${how} ${asItIs} That leaves ${share}% of what a contract makes.`
  return kept >= KEPT
    ? {
        ...line,
        answer: "holds",
        title: `${when} the rule still made money`,
        detail,
      }
    : {
        ...line,
        answer: "open",
        title: `${when} the rule made less than half of what it makes`,
        detail,
      }
}

function laterLine({ later, real }: Checks): CheckLine {
  const wait = later.ms === 1_000 ? "a second" : delay(later.ms)
  const line = { id: "later", name: `Orders ${wait} later` }
  const { stats } = later
  if (stats.trades === 0)
    return {
      ...line,
      answer: "fails",
      title: `With every order ${wait} later the rule made no trade`,
      detail: `Every order reached the exchange ${wait} later than in the result, and none of them filled. What the rule makes depends on being that fast.`,
    }
  return harderLine(
    line,
    `With every order ${wait} later`,
    `Every order reached the exchange ${wait} later than in the result. Then the rule ${madeEach(stats.net)} in ${counted(stats.trades, "trade", "trades")}.`,
    stats,
    real
  )
}

function worseLine({ worse, real }: Checks): CheckLine {
  const by = cents(worse.by)
  return harderLine(
    { id: "worse", name: `Fills ${by} worse` },
    `With every fill ${by} worse`,
    `The same trades, each bought for ${by} more and, where it got out before the result, sold for ${by} less. Then the rule ${madeEach(worse.stats.net)}.`,
    worse.stats,
    real
  )
}

/** One line for each question. None for a rule that never traded: there is nothing to ask about. */
export function checkLines(checks: Checks): CheckLine[] {
  if (checks.real.trades === 0) return []
  return [
    luckLine(checks),
    ...(checks.oldSignals ?? []).map((old) => oldSignalsLine(old, checks.real)),
    halvesLine(checks),
    newestLine(checks),
    laterLine(checks),
    worseLine(checks),
  ]
}

/** "4 of 6 checks hold, 1 fails and 1 is open." */
export function checksSummary(lines: readonly CheckLine[]): string {
  const count = (answer: CheckAnswer): number =>
    lines.filter((line) => line.answer === answer).length
  const [holds, fails, open] = [count("holds"), count("fails"), count("open")]
  const rest = [
    ...(fails > 0 ? [`${fails} ${fails === 1 ? "fails" : "fail"}`] : []),
    ...(open > 0 ? [`${open} ${open === 1 ? "is" : "are"} open`] : []),
  ]
  const held = `${holds} of ${counted(lines.length, "check", "checks")} hold`
  return rest.length > 0 ? `${held}, ${rest.join(" and ")}.` : `${held}.`
}
