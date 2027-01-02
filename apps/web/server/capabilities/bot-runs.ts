/**
 * What a bot trades and from when: every start, another strategy, and another version.
 * Each of them can end a paper run for good, and then its card says so.
 */
import {
  lateSettings,
  picksChanged,
  PLAN_CHANGED,
  readBot,
} from "../../app/api/bot/service"
import { readingOf, send } from "./bot-command"
import type { BotCommand, BotReading } from "../../app/bot/api"
import type { BotControl, BotPlan } from "@ktrader/core"
import {
  defaultPlan,
  knowsMoney,
  knowsOpenEnds,
  planFor,
  usesMoney,
} from "@ktrader/core"
import { DEFAULT_MONEY, followsEdge, PAPER_LIMITS } from "@ktrader/core/money"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { isForAnother } from "@ktrader/core/plan-key"
import { isMoveTo, moveProblem } from "@ktrader/core/release"
import { findVersion, versionName } from "@ktrader/core/strategy/catalog"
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
import { legMarkets, limitNow } from "./plain"
import {
  type Detail,
  botWords,
  detail,
  money,
  nameOf,
  plan,
  planDetails,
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

/** A version of the bot in a line: the start of its commit, and the private package when it has one. */
const versionWords7 = (version: {
  commit: string
  package?: string | null
}): string =>
  version.commit.slice(0, 7) +
  (version.package ? `, package ${version.package}` : "")

const planName = (of: BotPlan): string =>
  of.kind === "set" ? setName(of.legs) : nameOf(of.rule)

/** Every strategy of a plan with its coins, in one line. */
const eachOf = (of: BotPlan): string =>
  of.kind === "rule"
    ? nameOf(of.rule)
    : of.legs
        .map((leg) => `${nameOf(leg.rule)} on ${legMarkets(leg)}`)
        .join("; ")

const NO_SUCH_STRATEGY = no(
  404,
  "no_such_strategy",
  "There is no strategy with this name."
)

/** What starting over puts on duty, and the command for it. */
/**
 * What a call of `bot_assign_strategies` comes to on the bot as it stands. A rule or a market
 * that only the older plan held is not found, and then the older plan is the reason.
 */
async function wantedFor(
  strategies: Wanted,
  onPlan: string | undefined,
  { control, side, status }: BotReading,
  { tools }: Context
): ReturnType<typeof planOfWanted> {
  const paper = await tools.bot("paper")
  const made = await planOfWanted(strategies, control.plan, side, status, paper)
  return !made.ok && isForAnother(onPlan, control)
    ? no(409, "plan_changed", PLAN_CHANGED)
    : made
}

async function startOverOn(
  { strategy, strategies }: { strategy?: string; strategies?: Wanted },
  { control, status }: BotReading,
  { tools }: Context
): Promise<
  Answer<{ on: BotPlan; command: Extract<BotCommand, { kind: "start_over" }> }>
> {
  const bot = await tools.bot("paper")
  if (strategies !== undefined) {
    const made = await planOfWanted(
      strategies,
      control.plan,
      "paper",
      status,
      bot
    )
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
    async prepare({ bot, minutes }, context) {
      const read = await readingOf(bot, context)
      if (!read.ok) return read
      const reading = read.value
      const { lost = [], planProblem } = reading
      if (lost.length > 0) return no(409, "lost_settings", lostWords(lost))
      // Without a plan the start puts the first strategy of the catalog on duty.
      if (reading.control.plan !== null && planProblem !== null)
        return no(409, "bad_plan", planProblem)
      const missing = noBotForReal(reading, reading.now)
      if (missing !== null) return no(409, "no_bot", missing)
      const next = afterStart(reading)
      const until =
        minutes === null
          ? "until you stop it"
          : `for ${spanWords(minutes * MINUTE)}`
      return plan(
        `Start ${botWords(read.value)}, ${until}. It then buys and sells by itself.`,
        money(read.value.side),
        ...paperRunEnds(reading),
        ...planDetails(next.plan ?? defaultPlan()),
        ...moneyDetails(usesMoney(next) ? next : { ...next, money: null })
      )
    },
    run: ({ bot, minutes }, context) =>
      send(
        bot,
        { kind: "arm", forMs: minutes === null ? null : minutes * MINUTE },
        context,
        (name) => `Started ${name}.`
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
        () => "Started the paper run."
      ),
  },

  bot_start_over: {
    async prepare(input, context) {
      const read = await readingOf(input.bot, context)
      if (!read.ok) return read
      const { status, side } = read.value
      if (side === "real")
        return no(400, "bad_request", "Only a bot on paper can start over.")
      if (!knowsMoney(status)) return no(409, "old_bot", OLD_BOT)
      if (!knowsOpenEnds(status)) return no(409, "old_bot", OLD_FOR_OPEN_ENDS)
      const wanted = await startOverOn(input, read.value, context)
      if (!wanted.ok) return wanted
      return plan(
        `Start ${botWords(read.value)} over, in a new paper account, until you stop it.`,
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
      const read = await readingOf(input.bot, context)
      if (!read.ok) return read
      const wanted = await startOverOn(input, read.value, context)
      return wanted.ok
        ? send(
            input.bot,
            wanted.value.command,
            context,
            (name) => `Started ${name} over.`
          )
        : wanted
    },
  },

  bot_assign_strategy: {
    async prepare({ bot, strategy }, context) {
      const read = await readingOf(bot, context)
      if (!read.ok) return read
      const rule = await ruleOf(strategy, await context.tools.bot("paper"))
      if (rule === null) return NO_SUCH_STRATEGY
      return plan(
        `Put another strategy on duty for ${botWords(read.value)}.`,
        money(read.value.side),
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
    run: ({ bot, strategy, onPlan }, context) =>
      send(
        bot,
        { kind: "assign", strategy, ...(onPlan !== undefined && { onPlan }) },
        context,
        (name) => `Assigned the strategy to ${name}.`
      ),
  },

  bot_assign_strategies: {
    async prepare({ bot, strategies, onPlan }, context) {
      const read = await readingOf(bot, context)
      if (!read.ok) return read
      const { control } = read.value
      const made = await wantedFor(strategies, onPlan, read.value, context)
      if (!made.ok) return made
      return plan(
        `Put other strategies on duty for ${botWords(read.value)}, in place of all it has.`,
        money(read.value.side),
        detail("Strategies now", eachOf(control.plan ?? defaultPlan())),
        ...planDetails(made.value.plan),
        ...(paperRunStart(control) === null
          ? []
          : [...paperRunEnds(read.value), ...moneyDetails(FIRST_START)]),
        detail("What it does", planEditLines(read.value).join(" "))
      )
    },
    async run({ bot, strategies, onPlan }, context) {
      const read = await readingOf(bot, context)
      if (!read.ok) return read
      const made = await wantedFor(strategies, onPlan, read.value, context)
      return made.ok
        ? send(
            bot,
            {
              kind: "assign_set",
              legs: made.value.legs,
              ...(onPlan !== undefined && { onPlan }),
            },
            context,
            (name) => `Assigned the strategies to ${name}.`
          )
        : made
    },
  },

  bot_move: {
    async prepare(
      { commit: to, package: withPackage, paper, real, onPlan },
      context
    ) {
      const read = await readingOf("paper", context)
      if (!read.ok) return read
      const { release, now } = read.value
      // Says in words when the settings for real money do not answer.
      const readReal = await readBot(await context.tools.bot("real"))
      if (!readReal.ok) return readReal
      const problem = moveProblem(
        release,
        { commit: to, package: withPackage, strategies: { paper, real } },
        now,
        await lateSettings(await context.tools.bot("real"))
      )
      if (release === null || problem !== null)
        return no(409, "not_ready", problem ?? "No other version is ready.")
      const changed = await picksChanged(await context.tools.bot("paper"), {
        strategies: { paper, real },
        onPlan,
      })
      if (changed !== null) return no(409, "plan_changed", changed)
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
        detail("Version now", versionWords7(release.current)),
        detail(
          "Version from then on",
          versionWords7(
            [release.ready, release.previous].find(
              (one) =>
                one && isMoveTo({ commit: to, package: withPackage }, one)
            ) ?? { commit: to }
          )
        ),
        detail("Strategy on paper", strategy(paper)),
        detail("Strategy with real money", strategy(real)),
        ...(paper === null ? [] : paperRunEnds(read.value))
      )
    },
    run: ({ commit: to, package: withPackage, paper, real, onPlan }, context) =>
      send(
        "paper",
        {
          kind: "move",
          commit: to,
          ...(withPackage !== undefined && { package: withPackage }),
          strategies: { paper, real },
          ...(onPlan !== undefined && { onPlan }),
        },
        context,
        () => "Asked the bot's server to move to the other version."
      ),
  },
}
