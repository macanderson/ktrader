/**
 * What the owner has to say yes to. Each `prepare` says in plain words what will happen
 * and changes nothing. `approve.ts` compares it with a second one before it calls `run`,
 * so every fact that the yes rests on belongs into the details, and nothing that moves by
 * itself. `run` goes through the same services as the pages.
 */
import type { BotPlan, RiskLimits, Rule } from "@ktrader/core"
import {
  defaultPlan,
  knowsMoney,
  knowsShares,
  ruleChecksum,
  usesMoney,
} from "@ktrader/core"
import type { EdgeFollowing } from "@ktrader/core/edge-track"
import type { MoneyShares } from "@ktrader/core/money"
import { edgeFollowing, followsEdge } from "@ktrader/core/money"
import { paperRunStart } from "@ktrader/core/go-live/paper-run"
import { moveProblem } from "@ktrader/core/release"
import {
  findVersion,
  versionName,
  versionOf,
} from "@ktrader/core/strategy/catalog"
import { CENT, DOLLAR } from "@ktrader/core/units"
import { deleteRule } from "@ktrader/db"
import { parseMarket } from "@ktrader/kalshi/tickers"
import { dollars } from "@ktrader/ui/lib/format"

import { readBot, saveOwnPrice, sendCommand } from "../../app/api/bot/service"
import { saveAccount } from "../../app/api/settings/service"
import type { BotCommand, BotReading } from "../../app/bot/api"
import { isLossShare, LIMIT_FIELDS, limitProblem } from "../../app/bot/limits"
import {
  boundsSentence,
  followsSentence,
  moneyProblem,
  needsShares,
  settingsNow,
  sizingSentence,
} from "../../app/bot/money"
import { setName } from "../../app/bot/plan-words"
import { choosesSale, lostOrders } from "../../app/bot/reading"
import type { BotSide } from "../../app/bot/side"
import {
  lostWords,
  noBotForReal,
  OLD_BOT,
  OLD_FOR_SHARES,
  PAPER_RUN_TERMS,
  positionWords,
  spanWords,
} from "../../app/bot/words"
import { ruleOf } from "../../app/strategies/names"
import { commit, readSetup } from "../../lib/backtest/server/service"
import type { Answer } from "../http"

import { reactionOf, ruleMeant, runHere, sizingOf } from "./backtests"
import { type Changes, type Context, no, type Plan, yes } from "./handler"
import { legMarkets, limitNow, plainRule } from "./plain"

const MINUTE = 60_000

type Detail = Plan["details"][number]
const detail = (label: string, value: string): Detail => ({ label, value })
const plan = (summary: string, ...details: Detail[]): Answer<Plan> =>
  yes({ summary, details })

const BOT: Record<BotSide, string> = {
  real: "the bot with real money",
  paper: "the bot on paper",
}
const money = (side: BotSide): Detail =>
  detail(
    "Money",
    side === "real" ? "Real money, on your Kalshi account" : "Paper money"
  )

/** A rule for a person, and a mark that changes with the smallest part of it. */
const ruleDetails = (rule: Rule, name = nameOf(rule)): Detail[] => [
  detail("Strategy", name),
  detail("Rule", plainRule(rule)),
  detail("Fingerprint", ruleChecksum(rule)),
]
function nameOf(rule: Rule): string {
  const version = versionOf(rule)
  return version ? versionName(version) : "A rule of your own"
}

/** The bot as it stands. Refuses while its commands cannot be read: nobody should decide on a guess. */
async function readingOf(
  side: BotSide,
  { tools }: Context
): Promise<Answer<BotReading>> {
  const answer = await readBot(await tools.bot(side))
  if (!answer.ok) return answer
  const { controlProblem, storage } = answer.value
  if (storage === "memory")
    return no(
      503,
      "no_file_storage",
      "There is no file storage, so the bot cannot be given a command."
    )
  if (controlProblem === "damaged" || controlProblem === "unreachable")
    return no(
      409,
      "no_commands",
      "The commands of this bot cannot be read, so nobody can tell what this would change. Look at the Bot page."
    )
  return answer
}

const limitDetails = (limits: RiskLimits, shares?: MoneyShares): Detail[] =>
  LIMIT_FIELDS.map((field) =>
    detail(field.label, limitNow(field, limits, shares))
  )

async function send(
  side: BotSide,
  command: BotCommand,
  { tools }: Context,
  done: string
): Promise<Answer<string>> {
  const answer = await sendCommand(await tools.bot(side), command)
  if (!answer.ok) return answer
  return yes(
    answer.value.logged
      ? done
      : `${done} It could not be written to the list of commands.`
  )
}

type LimitsAsked = Parameters<Changes["bot_set_limits"]["prepare"]>[0]["limits"]
const SCALE = { dollars: DOLLAR, count: 1, percent: 1, seconds: 1 } as const
const LIMIT_OF: Record<
  Exclude<keyof LimitsAsked, `${string}Percent`>,
  { key: keyof RiskLimits; scale: number }
> = {
  maxOrderContracts: { key: "maxOrderContracts", scale: SCALE.count },
  maxMarketLossDollars: { key: "maxMarketLoss", scale: SCALE.dollars },
  maxOpenLossDollars: { key: "maxOpenLoss", scale: SCALE.dollars },
  maxDailyLossDollars: { key: "maxDailyLoss", scale: SCALE.dollars },
  maxTotalLossDollars: { key: "maxTotalLoss", scale: SCALE.dollars },
  maxDrawdownDollars: { key: "maxDrawdown", scale: SCALE.dollars },
  maxOpenOrders: { key: "maxOpenOrders", scale: SCALE.count },
  maxOrdersPerMinute: { key: "maxOrdersPerMinute", scale: SCALE.count },
  maxQuoteAgeSeconds: { key: "maxQuoteAgeMs", scale: 1_000 },
  minSecondsToClose: { key: "minSecondsToClose", scale: SCALE.seconds },
}

const SHARE_OF = {
  maxMarketLossPercent: "maxMarketLoss",
  maxOpenLossPercent: "maxOpenLoss",
  maxDailyLossPercent: "maxDailyLoss",
  maxTotalLossPercent: "maxTotalLoss",
  maxDrawdownPercent: "maxDrawdown",
} as const satisfies Partial<Record<keyof LimitsAsked, keyof RiskLimits>>

const TWICE = no(
  400,
  "bad_limits",
  "Give an amount in dollars or as a percent of the account, not both."
)

/** Percent as the share that the bot reads: 5 is 0.05. */
const share = (percent: number): number => Math.round(percent * 100) / 10_000

/**
 * The amounts of money with some of them changed. A sum and a share of the account take
 * each other's place, as on the Bot page.
 */
function withLimits(
  now: { limits: RiskLimits; shares?: MoneyShares },
  asked: LimitsAsked = {}
): Answer<{ limits: RiskLimits; shares: MoneyShares }> {
  const limits: Record<string, number | null> = { ...now.limits }
  const shares: MoneyShares = { ...now.shares }
  for (const [name, { key, scale }] of Object.entries(LIMIT_OF)) {
    const value = asked[name as keyof typeof LIMIT_OF]
    if (value === undefined) continue
    const field = LIMIT_FIELDS.find((one) => one.key === key)
    const stored = value === null ? null : Math.round(value * scale)
    const problem =
      stored === null || !field ? null : limitProblem(field, stored)
    if (problem !== null)
      return no(400, "bad_limits", `${field?.label}: ${problem}`)
    limits[key] = stored
    if (isLossShare(key)) delete shares[key]
  }
  for (const [name, key] of Object.entries(SHARE_OF)) {
    const percent = asked[name as keyof typeof SHARE_OF]
    if (percent === undefined) continue
    if (asked[`${key}Dollars`] != null) return TWICE
    limits[key] = null
    shares[key] = share(percent)
  }
  return yes({ limits: limits as unknown as RiskLimits, shares })
}

const limitChanges = (
  from: { limits: RiskLimits; shares?: MoneyShares },
  to: { limits: RiskLimits; shares?: MoneyShares }
): Detail[] =>
  LIMIT_FIELDS.flatMap((field) => {
    const [before, after] = [from, to].map((one) =>
      limitNow(field, one.limits, one.shares)
    )
    return before === after
      ? []
      : [detail(field.label, `From ${before} to ${after}`)]
  })

/** The money settings as they will be, from what is there and what was asked. */
function nextMoney(
  input: Parameters<Changes["bot_set_money"]["prepare"]>[0],
  reading: BotReading
): Answer<Extract<BotCommand, { kind: "money" }>> {
  const { side, sizing, followsEdge } = input
  const now = settingsNow(reading)
  const newAccount = input.paperAccountDollars !== undefined
  if (newAccount && side === "real")
    return no(
      400,
      "bad_money",
      "With real money the account is the one at Kalshi, so there is none to open."
    )
  const limited = withLimits(
    { limits: now.limits, shares: now.money.shares },
    input.limits
  )
  if (!limited.ok) return limited
  const { limits, shares } = limited.value

  let { minTrade, maxTrade } = now.money
  if (input.minTradeDollars !== undefined) {
    if (input.minTradePercent !== undefined) return TWICE
    minTrade = Math.round(input.minTradeDollars * DOLLAR)
    delete shares.minTrade
  }
  if (input.maxTradeDollars !== undefined) {
    if (input.maxTradePercent !== undefined && input.maxTradeDollars !== null)
      return TWICE
    maxTrade =
      input.maxTradeDollars === null
        ? null
        : Math.round(input.maxTradeDollars * DOLLAR)
    delete shares.maxTrade
  }
  if (input.minTradePercent !== undefined) {
    minTrade = 0
    shares.minTrade = share(input.minTradePercent)
  }
  if (input.maxTradePercent !== undefined) {
    maxTrade = null
    shares.maxTrade = share(input.maxTradePercent)
  }
  const edge = followsEdge
    ? { ...edgeFollowing(now.money), ...followsEdge }
    : now.money.edge
  const next = {
    bankroll:
      side === "real"
        ? 0
        : newAccount
          ? Math.round((input.paperAccountDollars ?? 0) * DOLLAR)
          : now.money.bankroll,
    sizing: sizing ? sizingOf(sizing) : now.money.sizing,
    minTrade,
    maxTrade,
    ...(Object.keys(shares).length > 0 && { shares }),
    ...(edge && { edge }),
  }
  const problem = moneyProblem(next, side === "paper")
  if (problem !== null) return no(400, "bad_money", problem)
  if (needsShares(next) && !knowsShares(reading.status))
    return no(409, "old_bot", OLD_FOR_SHARES)
  return yes({ kind: "money", money: next, limits, newAccount })
}

/**
 * The command for new limits alone. Where the trading settings are used, they hold the
 * shares of the account too, so the limits go with them.
 */
function nextLimits(
  side: BotSide,
  asked: LimitsAsked,
  reading: BotReading
): Answer<Extract<BotCommand, { kind: "money" | "limits" }>> {
  if (usesMoney(reading.control) && knowsMoney(reading.status))
    return nextMoney({ side, limits: asked }, reading)
  const next = withLimits(settingsNow(reading), asked)
  if (!next.ok) return next
  return Object.keys(next.value.shares).length > 0
    ? no(
        409,
        "sums_only",
        "This bot reads limits as sums in dollars only. Ask for dollars."
      )
    : yes({ kind: "limits", limits: next.value.limits })
}

const sharesOf = (
  command: Extract<BotCommand, { kind: "money" | "limits" }>
): MoneyShares | undefined =>
  command.kind === "money" ? command.money.shares : undefined

const edgeWords = ({ follows, priorOrders, halfLifeDays }: EdgeFollowing) =>
  `${follows ? "Follows the measured edge" : "Does not follow the measured edge"}, estimate counts as ${priorOrders} orders, results count half after ${halfLifeDays} days`

/** The plan that a start puts on duty: the one that is assigned, or else the first of the catalog. */
const startPlan = ({ control }: BotReading): BotPlan =>
  (paperRunStart(control) === null ? control.plan : null) ?? defaultPlan()

const planName = (of: BotPlan): string =>
  of.kind === "set" ? setName(of.legs) : nameOf(of.rule)

/** What a plan trades, with a mark for each rule that changes with the smallest part of it. */
const planDetails = (of: BotPlan): Detail[] =>
  of.kind === "rule"
    ? ruleDetails(of.rule)
    : of.legs.flatMap((leg, index) => [
        detail(`Strategy ${index + 1}`, nameOf(leg.rule)),
        detail(`Trades ${index + 1}`, legMarkets(leg)),
        detail(`Rule ${index + 1}`, plainRule(leg.rule)),
        detail(`Fingerprint ${index + 1}`, ruleChecksum(leg.rule)),
      ])

export const changes: Changes = {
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
      const missing = noBotForReal(reading, reading.now)
      if (missing !== null) return no(409, "no_bot", missing)
      const { money: size, limits } = settingsNow(reading)
      const until =
        minutes === null
          ? "until you stop it"
          : `for ${spanWords(minutes * MINUTE)}`
      return plan(
        `Start ${BOT[side]}, ${until}. It then buys and sells by itself.`,
        money(side),
        ...planDetails(startPlan(reading)),
        // Otherwise the rule itself says how much, and so do its words above.
        ...(usesMoney(reading.control)
          ? [
              detail("Size", sizingSentence(size.sizing)),
              detail("Bounds of a trade", boundsSentence(size)),
              ...(followsEdge(size)
                ? [detail("Measured edge", followsSentence(size))]
                : []),
            ]
          : []),
        ...limitDetails(limits, size.shares)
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

  bot_stop: {
    async prepare({ side, sells }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const reading = read.value
      if (sells !== undefined && !choosesSale(reading))
        return no(
          400,
          "bad_request",
          "Whether it sells what it holds can be chosen on paper only. Leave that out."
        )
      return plan(
        `Stop ${BOT[side]}.`,
        money(side),
        detail(
          "What it holds",
          positionWords(sells ?? reading.control.flattenOnStop)
        )
      )
    },
    run: ({ side, sells }, context) =>
      send(
        side,
        { kind: "stop", ...(sells !== undefined && { sells }) },
        context,
        `Stopped ${BOT[side]}.`
      ),
  },

  bot_set_limits: {
    async prepare({ side, limits }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const now = settingsNow(read.value)
      const next = nextLimits(side, limits, read.value)
      if (!next.ok) return next
      const changed = limitChanges(
        { limits: now.limits, shares: now.money.shares },
        { limits: next.value.limits, shares: sharesOf(next.value) }
      )
      return changed.length === 0
        ? no(409, "no_change", "These limits are set like this already.")
        : plan(`Change the limits of ${BOT[side]}.`, money(side), ...changed)
    },
    async run({ side, limits }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const next = nextLimits(side, limits, read.value)
      return next.ok
        ? send(side, next.value, context, `Changed the limits of ${BOT[side]}.`)
        : next
    },
  },

  bot_set_money: {
    async prepare(input, context) {
      const { side } = input
      const read = await readingOf(side, context)
      if (!read.ok) return read
      if (!usesMoney(read.value.control))
        return no(
          409,
          "not_paper",
          "These settings are not used on the demo exchange, nor for a rule that is frozen as proof."
        )
      if (!knowsMoney(read.value.status)) return no(409, "old_bot", OLD_BOT)
      const next = nextMoney(input, read.value)
      if (!next.ok) return next
      const now = settingsNow(read.value)
      const { money: size, limits, newAccount } = next.value
      const [before, after] = [boundsSentence(now.money), boundsSentence(size)]
      const [edge, nextEdge] = [
        edgeWords(edgeFollowing(now.money)),
        edgeWords(edgeFollowing(size)),
      ]
      const changed = [
        ...(JSON.stringify(now.money.sizing) === JSON.stringify(size.sizing)
          ? []
          : [
              detail("Size now", sizingSentence(now.money.sizing)),
              detail("Size from then on", sizingSentence(size.sizing)),
            ]),
        ...(before === after
          ? []
          : [
              detail("Bounds of a trade now", before),
              detail("Bounds from then on", after),
            ]),
        ...(edge === nextEdge
          ? []
          : [
              detail("Measured edge now", edge),
              detail("Measured edge from then on", nextEdge),
            ]),
        ...(newAccount
          ? [
              detail(
                "New paper account",
                `${dollars(size.bankroll)}. The old one ends.`
              ),
            ]
          : []),
        ...limitChanges(
          { limits: now.limits, shares: now.money.shares },
          { limits, shares: size.shares }
        ),
      ]
      return changed.length === 0
        ? no(409, "no_change", "These settings are like this already.")
        : plan(
            `Change the trade settings of ${BOT[side]}.`,
            money(side),
            ...changed
          )
    },
    async run(input, context) {
      const read = await readingOf(input.side, context)
      if (!read.ok) return read
      const next = nextMoney(input, read.value)
      return next.ok
        ? send(
            input.side,
            next.value,
            context,
            `Changed the trade settings of ${BOT[input.side]}.`
          )
        : next
    },
  },

  bot_start_paper_run: {
    async prepare(_, context) {
      const read = await readingOf("paper", context)
      return read.ok
        ? plan(
            "Start the bot on paper on the paper run. One that is under way goes on.",
            money("paper"),
            detail("Terms", PAPER_RUN_TERMS)
          )
        : read
    },
    run: (_, context) =>
      send(
        "paper",
        { kind: "paper_run", starts: true },
        context,
        "Started the paper run."
      ),
  },

  bot_assign_strategy: {
    async prepare({ side, strategy }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const rule = await ruleOf(strategy, await context.tools.bot(side))
      if (rule === null)
        return no(
          404,
          "no_such_strategy",
          "There is no strategy with this name."
        )
      return plan(
        `Put another strategy on duty for ${BOT[side]}.`,
        money(side),
        detail("Strategy now", planName(startPlan(read.value))),
        ...ruleDetails(rule),
        detail(
          "When",
          read.value.permission.ok
            ? "At once, because the bot is on"
            : "From the next start on"
        )
      )
    },
    run: ({ side, strategy }, context) =>
      send(
        side,
        { kind: "assign", strategy },
        context,
        `Assigned the strategy to ${BOT[side]}.`
      ),
  },

  bot_clear_order: {
    async prepare({ side, clientId }, context) {
      const read = await readingOf(side, context)
      if (!read.ok) return read
      const order = lostOrders(read.value, read.value.now).find(
        (one) => one.clientId === clientId
      )
      return order
        ? plan(
            `Give up an order of ${BOT[side]} that got no answer.`,
            money(side),
            detail("Contract", order.ticker),
            detail("Order", clientId),
            detail("Why it was sent", order.reason)
          )
        : no(
            409,
            "not_lost",
            "This is no order that got lost, so there is nothing to give up."
          )
    },
    run: ({ side, clientId }, context) =>
      send(side, { kind: "clear", clientId }, context, "Gave up the order."),
  },

  bot_move: {
    async prepare({ commit: to, paper, real }, context) {
      const read = await readingOf("paper", context)
      if (!read.ok) return read
      const { release, now } = read.value
      const problem = moveProblem(
        release,
        { commit: to, strategies: { paper, real } },
        now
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
        detail("Strategy with real money", strategy(real))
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

  own_price_save: {
    prepare({ ticker, contract, cents }) {
      if (parseMarket(ticker) === null)
        return Promise.resolve(
          no(400, "bad_request", `${ticker} is not a contract.`)
        )
      return Promise.resolve(
        plan(
          cents === null
            ? "Remove the price that you noted for a contract."
            : "Note what you paid for a contract. No order is placed.",
          detail("Contract", ticker),
          detail("Side", contract.toUpperCase()),
          ...(cents === null ? [] : [detail("Price", `${cents}¢`)])
        )
      )
    },
    async run({ ticker, contract, cents }, { tools }) {
      const answer = await saveOwnPrice(await tools.bot("real"), {
        ticker,
        side: contract,
        price: cents === null ? null : Math.round(cents * CENT),
      })
      return answer.ok
        ? yes(cents === null ? "Removed the price." : "Noted the price.")
        : answer
    },
  },

  rule_commit: {
    async prepare(input, context) {
      const meant = await ruleMeant(input, context)
      return meant.ok
        ? plan(
            `Save a rule as "${input.name}" and make it final. It can never be changed after that.`,
            ...ruleDetails(meant.value.rule, meant.value.name)
          )
        : meant
    },
    async run(input, context) {
      const meant = await ruleMeant(input, context)
      if (!meant.ok) return meant
      const answer = await commit(context.tools.backtest, {
        name: input.name,
        rule: meant.value.rule,
      })
      return answer.ok
        ? yes(`Saved the rule. Its id is ${answer.value.rule.id}.`)
        : answer
    },
  },

  rule_delete: {
    async prepare({ ruleId }, context) {
      const { rules } = await readSetup(context.tools.backtest)
      const rule = rules.find(({ id }) => id === ruleId)
      return rule
        ? plan(
            `Delete the saved rule "${rule.name}". Its backtests stay counted.`,
            ...ruleDetails(rule.rule)
          )
        : no(404, "not_saved", "There is no saved rule with this id.")
    },
    async run({ ruleId }, { tools, viewer }) {
      const db = await tools.openDb()
      if (!db)
        return no(
          503,
          "no_database",
          "No database is connected, so there are no saved rules."
        )
      await deleteRule(db, viewer, ruleId)
      return yes("Deleted the rule.")
    },
  },

  backtest_look: {
    async prepare(input, context) {
      const { rules, datasets } = await readSetup(context.tools.backtest)
      const rule = rules.find(({ id }) => id === input.ruleId)
      const dataset = datasets.find(({ info }) => info.id === input.dataset)
      if (!rule)
        return no(404, "not_saved", "There is no saved rule with this id.")
      if (!dataset)
        return no(404, "no_dataset", "There is no data with this id.")
      if (rule.committedTs === null)
        return no(409, "not_committed", "This rule is not final yet.")
      const { delayMs, kind } = reactionOf(input)
      return plan(
        `Use the one look at the locked weeks for "${rule.name}". A rule gets it once, ever.`,
        ...ruleDetails(rule.rule),
        detail("Data", dataset.info.title),
        detail(
          "Traded",
          `${kind === "bot" ? "By the bot" : "By hand"}, ${delayMs / 1_000} seconds after the signal`
        )
      )
    },
    async run(input, context) {
      const answer = await runHere(
        {
          datasetId: input.dataset,
          locked: true,
          ruleId: input.ruleId,
          reaction: reactionOf(input),
        },
        input,
        context
      )
      return answer.ok
        ? yes(
            `The locked weeks were run. The result: ${JSON.stringify(answer.value)}`
          )
        : answer
    },
  },

  settings_save: {
    prepare: ({ bankrollDollars, risk }) =>
      Promise.resolve(
        plan(
          "Change your settings. Suggested sizes follow them.",
          ...(bankrollDollars === undefined
            ? []
            : [
                detail(
                  "Bankroll",
                  dollars(Math.round(bankrollDollars * DOLLAR))
                ),
              ]),
          ...(risk === undefined
            ? []
            : [detail("Size", risk === "careful" ? "Careful" : "Standard")])
        )
      ),
    async run({ bankrollDollars, risk }, { tools, viewer }) {
      const answer = await saveAccount(
        { ...tools, viewer },
        {
          values: {
            ...(bankrollDollars !== undefined && {
              bankroll: Math.round(bankrollDollars * DOLLAR),
            }),
            ...(risk !== undefined && { risk }),
          },
        }
      )
      return answer.ok ? yes("Changed your settings.") : answer
    },
  },

  job_run: {
    prepare: ({ job }) =>
      Promise.resolve(
        plan(
          `Run the scheduled job "${job}" now, outside its schedule.`,
          detail("Job", job)
        )
      ),
    run: ({ job }, { tools }) => tools.startJob(job, tools.env),
  },
}
