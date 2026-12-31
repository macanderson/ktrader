/**
 * What the Backtest page says about the checks of a result: how far it can be
 * trusted, one answer for each question. Pure, so that every sentence is tested.
 * The numbers are the engine's (`runChecks`).
 */
import type { BacktestStats, BacktestVerdict } from "@ktrader/core"
import { FEWEST_DAYS } from "@ktrader/core/sim/robust"
import type { Checks, OldSignals, WalkForward } from "@ktrader/core/sim/robust"
import type { CheckAnswer, CheckLine } from "@ktrader/ui/kit/check-list"
import { betweenEach, cents, delay, perContract } from "@ktrader/ui/lib/format"
import { BACKTEST_WORDS } from "@ktrader/ui/lib/words"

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

/**
 * Where trades got out before the result, the check is about the entries, each held
 * to it: see `heldToResult` of the engine. So it cannot say that such a rule made
 * more than luck does while the rule made nothing, nor that luck explains what a
 * rule made with its exits.
 */
function luckLine(
  { luck, real }: Checks,
  verdict: BacktestVerdict | undefined
): CheckLine {
  const line = { id: "luck", name: "Luck in the results" }
  const { runs, beaten, early, qty, low, high, tries, needed } = luck
  const beat = Math.round(beaten * runs)
  const all = runs.toLocaleString("en-US")
  const isEarly = early > 0
  const subject = isEarly ? "Its entries" : "The rule"
  // The worst and the best twentieth of the runs, for one contract.
  const [from, to] = [low / qty, high / qty]
  // Every try on the same data raises what a result has to beat, as it raises the bar of the result itself.
  const after =
    tries === 1 ? "" : ` after ${counted(tries, "try", "tries")} on this data`
  const bar =
    needed === null
      ? `${all} runs are too few to tell luck from more${after}.`
      : `To be more than luck${after}, ${isEarly ? "the entries have" : "it has"} to beat ${needed.toLocaleString("en-US")} runs.`
  const settled = isEarly
    ? `every trade as if it had been held to its result, also the ${early.toLocaleString("en-US")} of ${real.trades.toLocaleString("en-US")} that got out or sold before it, with every fee the trade paid. It settles each`
    : "every trade and settles it"
  const made = isEarly
    ? `Held to the result, these entries ${madeEach(luck.real / qty)}. With its early exits the rule ${madeEach(real.net)}. What the exits added or took is not tested here.`
    : `The rule ${madeEach(real.net)}.`
  const detail = `Each run takes ${settled} as a fair bet at the price it paid: a contract bought at 60¢ wins 6 times in 10. In 9 of 10 runs a contract made ${betweenEach((from + to) / 2, (to - from) / 2)}. ${made} ${bar}`
  const beatThem = `${subject} beat ${beat.toLocaleString("en-US")} of ${all} runs on luck alone`
  if (needed !== null && beat >= needed)
    return isEarly && real.pnl <= 0
      ? {
          ...line,
          answer: "open",
          title: `${beatThem}, but the rule made no money`,
          detail,
        }
      : {
          ...line,
          answer: "holds",
          title: beatThem,
          // The result's own answer can be more careful than this check, and the reader sees both.
          detail:
            verdict === "could_be_luck"
              ? `${detail} The result is still called "${BACKTEST_WORDS.could_be_luck.title}", because that answer asks for more: it goes by how much the days differ, and each half of them has to hold on its own.`
              : detail,
        }
  if (beaten >= 0.5)
    return {
      ...line,
      answer: "open",
      title: `${beatThem}, too few to rule luck out`,
      detail,
    }
  return {
    ...line,
    // What the exits made, this check cannot put down to luck.
    answer: isEarly && real.pnl > 0 ? "open" : "fails",
    title: `Luck alone did as well or better${isEarly ? " than its entries" : ""} in ${(runs - beat).toLocaleString("en-US")} of ${all} runs`,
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

/** "That leaves 83% of its profit." Rounded down, so that "less than half" never stands next to "50%". */
const leftOf = (kept: number): string =>
  kept >= 1
    ? "That is no less than its profit as it is."
    : `That leaves ${Math.floor(kept * 100 + 1e-9)}% of its profit.`

function laterLine({ later, real }: Checks): CheckLine {
  const wait = later.ms === 1_000 ? "a second" : delay(later.ms)
  const line = { id: "later", name: `Orders ${wait} later` }
  const when = `With every order ${wait} later`
  const { stats, missed } = later
  const arrived = `Every order reached the exchange ${wait} later than in the result.`
  if (stats.trades === 0 && missed.orders === 0)
    return {
      ...line,
      answer: "fails",
      title: `${when} the rule made no trade`,
      detail: `${arrived.slice(0, -1)}, and none of them filled. What the rule makes depends on being that fast.`,
    }

  // Bars have one price each, so they cannot show a price that is gone a second later.
  const [they, them] = missed.orders === 1 ? ["it", "it"] : ["they", "them"]
  const gone =
    missed.orders === 0
      ? []
      : [
          `${counted(missed.orders, "order", "orders")} that may pay no more than the price ${they} saw bought nothing, because the next price in the data was higher or nobody sold any more. At the price ${they} saw ${they} would have ${madeEach(missed.paper / missed.qty)}.`,
        ]
  const without =
    missed.orders === 0 ? "Then the rule" : `Without ${them} the rule`
  // A rule whose order bought nothing looks again, so it has more trades left than the rest of the orders.
  const again = missed.orders === 0 ? "" : " looked again later and"
  const then =
    stats.trades === 0
      ? `${without} made no trade.`
      : `${without}${again} ${madeEach(stats.net)} in ${counted(stats.trades, "trade", "trades")}.`
  const asItIs = `As it is, it ${madeEach(real.net)} in ${counted(real.trades, "trade", "trades")}.`
  const detail = [arrived, ...gone, then, asItIs].join(" ")
  const bounds =
    "The data shows that a price moved, not when. The result as it is takes these orders as filled and this run takes them as missed, so the truth lies between the two. An order that may pay more can still fill."

  // A rule that loses as it is has nothing to keep.
  if (real.pnl <= 0)
    return stats.pnl > 0
      ? {
          ...line,
          answer: "holds",
          title: `${when} the rule made money`,
          detail,
        }
      : {
          ...line,
          answer: "fails",
          title: `${when} the rule made no money`,
          detail,
        }
  if (stats.pnl <= 0)
    return missed.orders > 0
      ? {
          ...line,
          answer: "open",
          title: `All of the profit depends on orders whose price can be gone ${wait} later`,
          detail: `${detail} ${bounds}`,
        }
      : {
          ...line,
          answer: "fails",
          title: `${when} the rule made no money`,
          detail,
        }
  const kept = stats.pnl / real.pnl
  const left = `${detail} ${leftOf(kept)}`
  if (kept >= KEPT)
    return {
      ...line,
      answer: "holds",
      title: `${when} the rule still made money`,
      detail: left,
    }
  return missed.orders > 0
    ? {
        ...line,
        answer: "open",
        title: `More than half of the profit depends on orders whose price can be gone ${wait} later`,
        detail: `${left} ${bounds}`,
      }
    : {
        ...line,
        answer: "open",
        title: `${when} the rule made less than half of what it makes`,
        detail: left,
      }
}

function worseLine({ worse, real }: Checks): CheckLine {
  const by = cents(worse.by)
  const line = { id: "worse", name: `Fills ${by} worse` }
  const when = `With every fill ${by} worse`
  const { stats } = worse
  const detail = `The same trades, each bought for ${by} more and, where it got out before the result, sold for ${by} less. Then the rule ${madeEach(stats.net)}. As it is, it ${madeEach(real.net)}.`
  if (stats.pnl <= 0)
    return {
      ...line,
      answer: "fails",
      title: `${when} the rule made no money`,
      detail,
    }
  // The same trades for a cent more each: a rule that loses as it is loses more.
  const kept = real.pnl > 0 ? stats.pnl / real.pnl : 1
  const left = `${detail} ${leftOf(kept)}`
  return kept >= KEPT
    ? {
        ...line,
        answer: "holds",
        title: `${when} the rule still made money`,
        detail: left,
      }
    : {
        ...line,
        answer: "open",
        title: `${when} the rule made less than half of what it makes`,
        detail: left,
      }
}

/**
 * One line for each question. None for a rule that never traded: there is nothing
 * to ask about. `verdict` is the answer of the result itself, as the page shows it.
 */
export function checkLines(
  checks: Checks,
  verdict?: BacktestVerdict
): CheckLine[] {
  if (checks.real.trades === 0) return []
  return [
    luckLine(checks, verdict),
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
