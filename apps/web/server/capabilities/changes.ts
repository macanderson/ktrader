/**
 * Every change that an agent can make. Each `prepare` says in plain words what will happen
 * and changes nothing. `carry.ts` compares it with a second one before it calls `run`, so
 * every fact that the change rests on belongs into the details, and nothing that moves by
 * itself. `run` goes through the same services as the pages.
 */
import { CENT, DOLLAR } from "@ktrader/core/units"
import {
  FALSE_ALARMS_KEY,
  TELLS_DOUBT_KEY,
} from "@ktrader/core/watch/false-alarms"
import { parseMarket } from "@ktrader/kalshi/tickers"
import { dollars } from "@ktrader/ui/lib/format"
import { saveOwnPrice } from "../../app/api/bot/service"
import { saveAccount } from "../../app/api/settings/service"
import {
  deleteStrategies,
  restoreStrategies,
  strategiesMeant,
} from "../../app/strategies/deleted"
import { isStrategyRef, type StrategyRef } from "../../app/strategies/names"
import { EFFORT_NAMES, PROVIDER_NAMES } from "../../lib/agent/provider"
import { commit, readSetup } from "../../lib/backtest/server/service"
import { agentWith, saveProvider } from "../agent/provider"
import { reactionOf, ruleMeant, runHere } from "./backtests"
import { type Changes, no, yes } from "./handler"
import { botChanges } from "./bot-changes"
import type { botListChanges } from "./bot-list"
import { detail, plan, ruleDetails } from "./change-words"

/** The registry has checked their form already. */
const refsOf = (names: readonly string[]): StrategyRef[] =>
  names.filter(isStrategyRef)

/** Every change but those that `candidates.ts`, `experiments.ts`, `bot-list.ts` and `coding.ts` hold beside their readers. */
export const changes: Omit<
  Changes,
  | "candidate_write"
  | "experiment_register"
  | "experiment_record_result"
  | keyof typeof botListChanges
  | Extract<keyof Changes, `coding_${string}`>
> = {
  ...botChanges,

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
    async run({ ruleId }, { tools }) {
      const answer = await deleteStrategies(
        [`saved:${ruleId}`],
        await tools.bot("paper")
      )
      return answer.ok ? yes("Deleted the rule.") : answer
    },
  },

  strategy_delete: {
    async prepare({ strategies }, { tools }) {
      const meant = await strategiesMeant(
        refsOf(strategies),
        await tools.bot("paper")
      )
      return meant.ok
        ? plan(
            "Delete strategies from every list to pick from. A bot that trades one goes on.",
            ...meant.value.map(({ name, ref }) => detail(name, ref))
          )
        : meant
    },
    async run({ strategies }, { tools }) {
      const answer = await deleteStrategies(
        refsOf(strategies),
        await tools.bot("paper")
      )
      return answer.ok
        ? yes(`Deleted ${answer.value.deleted.join("; ")}.`)
        : answer
    },
  },

  strategy_restore: {
    async prepare({ strategies }, { tools }) {
      const meant = await strategiesMeant(
        refsOf(strategies),
        await tools.bot("paper")
      )
      return meant.ok
        ? plan(
            "Put deleted strategies back into every list to pick from.",
            ...meant.value.map(({ name, ref }) => detail(name, ref))
          )
        : meant
    },
    async run({ strategies }, { tools }) {
      const answer = await restoreStrategies(
        refsOf(strategies),
        await tools.bot("paper")
      )
      return answer.ok
        ? yes(`Put back ${answer.value.restored.join("; ")}.`)
        : answer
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
            // Also what stays of it in the log of changes, so a look that runs as a job leaves its id there.
            `The look is used up, and backtest_result has the whole answer. How it stands now: ${JSON.stringify(answer.value)}`
          )
        : answer
    },
  },

  settings_save: {
    prepare: ({
      bankrollDollars,
      risk,
      kellySharePercent,
      maxTradeDollars,
      falseAlarms,
      mailWhenInDoubt,
    }) =>
      Promise.resolve(
        plan(
          "Change your settings. Suggested sizes and the watch follow them.",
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
            : [detail("Size", risk === "careful" ? "Careful" : "Standard")]),
          ...(kellySharePercent === undefined
            ? []
            : [detail("Share of the Kelly stake", `${kellySharePercent}%`)]),
          ...(maxTradeDollars === undefined
            ? []
            : [
                detail(
                  "Largest trade",
                  maxTradeDollars === null
                    ? "No cap"
                    : dollars(Math.round(maxTradeDollars * DOLLAR))
                ),
              ]),
          ...(falseAlarms === undefined
            ? []
            : [detail("False alarms", falseAlarms.replaceAll("_", " "))]),
          ...(mailWhenInDoubt === undefined
            ? []
            : [
                detail(
                  "Mail when a sign is in doubt",
                  mailWhenInDoubt ? "Yes" : "No"
                ),
              ])
        )
      ),
    async run(
      {
        bankrollDollars,
        risk,
        kellySharePercent,
        maxTradeDollars,
        falseAlarms,
        mailWhenInDoubt,
      },
      { tools, viewer }
    ) {
      const answer = await saveAccount(
        { ...tools, viewer },
        {
          values: {
            ...(bankrollDollars !== undefined && {
              bankroll: Math.round(bankrollDollars * DOLLAR),
            }),
            ...(risk !== undefined && { risk }),
            ...(kellySharePercent !== undefined && {
              risk: Math.round(kellySharePercent * 100),
            }),
            // The settings keep no cap as 0.
            ...(maxTradeDollars !== undefined && {
              maxTrade: Math.round((maxTradeDollars ?? 0) * DOLLAR),
            }),
            ...(falseAlarms !== undefined && {
              [FALSE_ALARMS_KEY]: falseAlarms,
            }),
            ...(mailWhenInDoubt !== undefined && {
              [TELLS_DOUBT_KEY]: mailWhenInDoubt,
            }),
          },
        }
      )
      return answer.ok ? yes("Changed your settings.") : answer
    },
  },

  agent_settings_save: {
    async prepare(input, { tools, viewer }) {
      const asked = await agentWith(input, { ...tools, viewer })
      if (!asked.ok) return asked
      const { id, model, effort } = asked.value
      return plan(
        "Change which model answers for the agent, from the next message on.",
        detail("Provider", PROVIDER_NAMES[id]),
        detail("Model", model),
        detail("Effort", effort === null ? "Not sent" : EFFORT_NAMES[effort])
      )
    },
    async run(input, { tools, viewer }) {
      const asked = await agentWith(input, { ...tools, viewer })
      if (!asked.ok) return asked
      const saved = await saveProvider({ ...tools, viewer }, asked.value)
      return saved.ok
        ? yes(`${asked.value.model} answers from the next message on.`)
        : saved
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
