/**
 * What a bot trades and from when: every start, another strategy, and another version.
 * Each of them can end a paper run for good, and then its card says so.
 *
 * Only agents come this way, so `notOurBest` is asked here: it keeps them from giving the
 * bot with real money a strategy that is not among the best. A person uses the pages.
 */
import { readBot } from "../../app/api/bot/service"
import { readingOf, send } from "./bot-command"
import type { BotCommand, BotReading } from "../../app/bot/api"
import type { BotControl, BotPlan, BotStatusDetails } from "@ktrader/core"
import {
  defaultPlan,
  knowsMoney,
  knowsOpenEnds,
  planFor,
  ruleChecksum,
  usesMoney,
} from "@ktrader/core"
import { DEFAULT_MONEY, followsEdge, PAPER_LIMITS } from "@ktrader/core/money"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { legsOf } from "@ktrader/core/plan-legs"
import { moveProblem, settingsInUse } from "@ktrader/core/release"
import {
  bodyHash,
  findVersion,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { isOurBest } from "@ktrader/kalshi/setup-parts"
import { dollars } from "@ktrader/ui/lib/format"
import { LIMIT_FIELDS } from "../../app/bot/limits"
import {
  boundsSentence,
  followsSentence,
  settingsNow,
  sizingSentence,
} from "../../app/bot/money"
import {
  endsPaperRunWords,
  planEditLines,
  setName,
} from "../../app/bot/plan-words"
import { keepsPaperRun, paperRunOf } from "../../app/bot/reading"
import {
  lostWords,
  noBotForReal,
  OLD_BOT,
  OLD_FOR_OPEN_ENDS,
  OLD_FOR_PAPER_RUN,
  OPENS_PAPER_RUN,
  PAPER_RUN_TERMS,
  spanWords,
} from "../../app/bot/words"
import { ruleOf } from "../../app/strategies/names"
import { planOfWanted, type Wanted } from "./bot-sets"
import type { Answer } from "../http"
import { type Changes, type Context, no, yes } from "./handler"
import { legMarkets, limitNow, plainRule } from "./plain"
import {
  type Detail,
  BOT,
  detail,
  money,
  nameOf,
  plan,
  ruleDetails,
} from "./change-words"

const MINUTE = 60_000

/**
 * The commands as they are after a start on a strategy (`armBot`). `bot-runs.test.ts`
 * holds this against what a start really stores.
 */
function afterStart({ control, status }: BotReading): BotControl {
  const next: BotControl = {
    ...control,
    plan: control.plan ?? defaultPlan(),
    ...(paperRunStart(control) !== null && {
      ...FIRST_START,
      plan: defaultPlan(),
    }),
  }
  // A start removes the trading settings that an older bot cannot read.
  if (!knowsMoney(status)) return { ...next, money: null }
  return usesMoney(next) ? { ...next, ...settingsNow({ control: next }) } : next
}

/** The money and the limits of a new paper account that no paper run is on. */
const FIRST_START = { money: DEFAULT_MONEY, limits: PAPER_LIMITS }

/** How much is traded and what stops it. Without `money` the rule itself says how much, and so do its words. */
const moneyDetails = ({
  money: size,
  limits,
}: Pick<BotControl, "money" | "limits">): Detail[] => [
  ...(size === null
    ? []
    : [
        detail("Size", sizingSentence(size.sizing)),
        detail("Bounds of a trade", boundsSentence(size)),
        ...(followsEdge(size)
          ? [detail("Measured edge", followsSentence(size))]
          : []),
      ]),
  ...LIMIT_FIELDS.map((field) =>
    detail(field.label, limitNow(field, limits, size?.shares))
  ),
]

const paperRunEnds = (reading: BotReading): Detail[] => {
  const words = endsPaperRunWords(reading)
  return words === null ? [] : [detail("Paper run", words)]
}

const planName = (of: BotPlan): string =>
  of.kind === "set" ? setName(of.legs) : nameOf(of.rule)

/** Every strategy of a plan with its coins, in one line. */
const eachOf = (of: BotPlan): string =>
  of.kind === "rule"
    ? nameOf(of.rule)
    : of.legs
        .map((leg) => `${nameOf(leg.rule)} on ${legMarkets(leg)}`)
        .join("; ")

/** What a plan trades, with a mark for each rule that changes with the smallest part of it. */
const planDetails = (of: BotPlan): Detail[] =>
  of.kind === "rule"
    ? ruleDetails(of.rule)
    : of.legs.flatMap((leg, index) => [
        detail(
          `Strategy ${index + 1}`,
          `${nameOf(leg.rule)}, named "${leg.id}" in its orders`
        ),
        detail(`Trades ${index + 1}`, legMarkets(leg)),
        detail(`Rule ${index + 1}`, plainRule(leg.rule)),
        detail(`Fingerprint ${index + 1}`, ruleChecksum(leg.rule)),
      ])

const NO_SUCH_STRATEGY = no(
  404,
  "no_such_strategy",
  "There is no strategy with this name."
)

/** Every strategy of a plan on every series it trades, a name each. */
const tradedBy = (of: BotPlan | null) =>
  of === null
    ? []
    : legsOf(of, DEFAULT_SERIES).flatMap(({ rule, markets }) =>
        markets.map(({ series }) => ({
          rule,
          series,
          key: `${bodyHash(rule)} ${series}`,
        }))
      )

/**
 * Why an agent may not put this plan on the bot with real money. Null when each strategy
 * is one of our best, or is on that bot already, where a person may have put it. On paper
 * an agent tries whatever it likes: that is how the next best one is found.
 */
function notOurBest(
  next: BotPlan,
  held: BotPlan | null,
  status: Pick<BotStatusDetails, "engine"> | null
): Answer<never> | null {
  const has = new Set(tradedBy(held).map(({ key }) => key))
  const other = tradedBy(next).find(
    ({ rule, series, key }) => !has.has(key) && !isOurBest(rule, series, status)
  )
  return other === undefined
    ? null
    : no(
        403,
        "not_our_best",
        `${nameOf(other.rule)} on ${other.series} is not one of our best strategies, so an agent cannot give it to the bot with real money. bot_status lists the best ones under bestSetups. On paper every strategy can run.`
      )
}

/** What starting over puts on duty, and the command for it. */
async function startOverOn(
  { strategy, strategies }: { strategy?: string; strategies?: Wanted },
  { control, status }: BotReading,
  { tools }: Context
): Promise<
  Answer<{ on: BotPlan; command: Extract<BotCommand, { kind: "start_over" }> }>
> {
  const bot = await tools.bot("paper")
  if (strategies !== undefined) {
    const made = await planOfWanted(strategies, control.plan, status, bot)
    if (!made.ok) return made
    const { legs, plan: on } = made.value
    return yes({ on, command: { kind: "start_over", legs } })
  }
  const rule = strategy === undefined ? null : await ruleOf(strategy, bot)
  return rule === null || strategy === undefined
    ? NO_SUCH_STRATEGY
    : yes({ on: planFor(rule), command: { kind: "start_over", strategy } })
}

export const botRuns: Pick<
  Changes,
  | "bot_start"
  | "bot_start_paper_run"
  | "bot_start_over"
  | "bot_assign_strategy"
  | "bot_assign_strategies"
  | "bot_move"
> = {
  bot_start: {
    async prepare({ side, minutes }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const reading = read.value
      const { lost = [], planProblem } = reading
      if (lost.length > 0) return no(409, "lost_settings", lostWords(lost))
      // Without a plan the start puts the first strategy of the catalog on duty.
      if (reading.control.plan !== null && planProblem !== null)
        return no(409, "bad_plan", planProblem)
      const refused =
        side === "real" && reading.control.plan === null
          ? notOurBest(defaultPlan(), null, reading.status)
          : null
      if (refused !== null) return refused
      const missing = noBotForReal(reading, reading.now)
      if (missing !== null) return no(409, "no_bot", missing)
      const next = afterStart(reading)
      const until =
        minutes === null
          ? "until you stop it"
          : `for ${spanWords(minutes * MINUTE)}`
      return plan(
        `Start ${BOT[side]}, ${until}. It then buys and sells by itself.`,
        money(side),
        ...paperRunEnds(reading),
        ...planDetails(next.plan ?? defaultPlan()),
        ...moneyDetails(usesMoney(next) ? next : { ...next, money: null })
      )
    },
    run: ({ side, minutes }, context) =>
      send(
        side,
        { kind: "arm", forMs: minutes === null ? null : minutes * MINUTE },
        context,
        `Started ${BOT[side]}.`
      ),
  },

  bot_start_paper_run: {
    async prepare(_, context) {
      const read = await readingOf("paper", context)
      if (!read.ok) return read
      if (!keepsPaperRun(read.value))
        return no(409, "old_bot", OLD_FOR_PAPER_RUN)
      const run = paperRunOf(read.value)
      return run !== null && !run.isOld
        ? plan(
            "Start the bot on paper. It goes on with the paper run in the same paper account.",
            money("paper"),
            detail("Terms", PAPER_RUN_TERMS)
          )
        : plan(
            "Start the bot on paper on a new paper run.",
            money("paper"),
            detail("Paper account", OPENS_PAPER_RUN),
            detail("Terms", PAPER_RUN_TERMS)
          )
    },
    run: (_, context) =>
      send(
        "paper",
        { kind: "paper_run", starts: true },
        context,
        "Started the paper run."
      ),
  },

  bot_start_over: {
    async prepare(input, context) {
      const read = await readingOf("paper", context)
      if (!read.ok) return read
      const { status } = read.value
      if (!knowsMoney(status)) return no(409, "old_bot", OLD_BOT)
      if (!knowsOpenEnds(status)) return no(409, "old_bot", OLD_FOR_OPEN_ENDS)
      const wanted = await startOverOn(input, read.value, context)
      if (!wanted.ok) return wanted
      return plan(
        "Start the bot on paper over, in a new paper account, until you stop it.",
        money("paper"),
        detail(
          "Paper account",
          endsPaperRunWords(read.value) ??
            `A new one with ${dollars(DEFAULT_MONEY.bankroll, 0)} takes the place of the one there is. The trade record stays.`
        ),
        ...planDetails(wanted.value.on),
        ...moneyDetails(FIRST_START)
      )
    },
    async run(input, context) {
      const read = await readingOf("paper", context)
      if (!read.ok) return read
      const wanted = await startOverOn(input, read.value, context)
      return wanted.ok
        ? send(
            "paper",
            wanted.value.command,
            context,
            "Started the bot on paper over."
          )
        : wanted
    },
  },

  bot_assign_strategy: {
    async prepare({ side, strategy }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const rule = await ruleOf(strategy, await context.tools.bot(side))
      if (rule === null) return NO_SUCH_STRATEGY
      const { control, status } = read.value
      const refused =
        side === "real" ? notOurBest(planFor(rule), control.plan, status) : null
      if (refused !== null) return refused
      return plan(
        `Put another strategy on duty for ${BOT[side]}.`,
        money(side),
        detail(
          "Strategy now",
          planName(read.value.control.plan ?? defaultPlan())
        ),
        ...ruleDetails(rule),
        ...(paperRunStart(read.value.control) === null
          ? []
          : [...paperRunEnds(read.value), ...moneyDetails(FIRST_START)]),
        detail(
          "When",
          read.value.permission.ok
            ? "At once, because the bot is on"
            : "From the next start on"
        )
      )
    },
    run: ({ side, strategy, onPlan }, context) =>
      send(
        side,
        { kind: "assign", strategy, ...(onPlan !== undefined && { onPlan }) },
        context,
        `Assigned the strategy to ${BOT[side]}.`
      ),
  },

  bot_assign_strategies: {
    async prepare({ side, strategies }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const { control, status } = read.value
      const made = await planOfWanted(
        strategies,
        control.plan,
        status,
        await context.tools.bot(side)
      )
      if (!made.ok) return made
      const refused =
        side === "real"
          ? notOurBest(made.value.plan, control.plan, status)
          : null
      if (refused !== null) return refused
      return plan(
        `Put other strategies on duty for ${BOT[side]}, in place of all it has.`,
        money(side),
        detail("Strategies now", eachOf(control.plan ?? defaultPlan())),
        ...planDetails(made.value.plan),
        ...(paperRunStart(control) === null
          ? []
          : [...paperRunEnds(read.value), ...moneyDetails(FIRST_START)]),
        detail("What it does", planEditLines(read.value).join(" "))
      )
    },
    async run({ side, strategies, onPlan }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const { control, status } = read.value
      const made = await planOfWanted(
        strategies,
        control.plan,
        status,
        await context.tools.bot(side)
      )
      return made.ok
        ? send(
            side,
            {
              kind: "assign_set",
              legs: made.value.legs,
              ...(onPlan !== undefined && { onPlan }),
            },
            context,
            `Assigned the strategies to ${BOT[side]}.`
          )
        : made
    },
  },

  bot_move: {
    async prepare({ commit: to, paper, real }, context) {
      if (real !== null) {
        const version = findVersion(real)
        if (version === null)
          return no(
            403,
            "not_our_best",
            `${real} is not one of our best strategies. Leave "real" out to keep the strategy, or name one of bestSetups in bot_status.`
          )
        // The engine that trades it then is the one of the new version.
        const refused = notOurBest(planFor(version.rule), null, null)
        if (refused !== null) return refused
      }
      const read = await readingOf("paper", context)
      if (!read.ok) return read
      const { release, now } = read.value
      // Both bots move, and the settings for real money can hold what an older version does not read.
      // When nobody can read them, no bot trades by them. That may not hold up a move.
      const readReal = await readBot(await context.tools.bot("real"))
      if (!readReal.ok) return readReal
      const problem = moveProblem(
        release,
        { commit: to, strategies: { paper, real } },
        now,
        settingsInUse(readReal.value.control.money)
      )
      if (release === null || problem !== null)
        return no(409, "not_ready", problem ?? "No other version is ready.")
      const strategy = (id: string | null): string => {
        const version = id === null ? undefined : findVersion(id)
        return id === null
          ? "Stays as it is"
          : version
            ? versionName(version)
            : id
      }
      return plan(
        "Move both bots to another version. Both restart, the one with real money too.",
        detail("Version now", release.current.commit.slice(0, 7)),
        detail("Version from then on", to.slice(0, 7)),
        detail("Strategy on paper", strategy(paper)),
        detail("Strategy with real money", strategy(real)),
        ...(paper === null ? [] : paperRunEnds(read.value))
      )
    },
    run: ({ commit: to, paper, real }, context) =>
      send(
        "paper",
        { kind: "move", commit: to, strategies: { paper, real } },
        context,
        "Asked the bot's server to move to the other version."
      ),
  },
}
