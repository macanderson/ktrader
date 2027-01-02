/**
 * Every change that an agent can make. Each `prepare` says in plain words what will happen
 * and changes nothing. `carry.ts` compares it with a second one before it calls `run`, so
 * every fact that the change rests on belongs into the details, and nothing that moves by
 * itself. `run` goes through the same services as the pages.
 */
import { CENT } from "@ktrader/core/units"
import {
  FALSE_ALARMS_KEY,
  TELLS_DOUBT_KEY,
} from "@ktrader/core/watch/false-alarms"
import { parseMarket } from "@ktrader/kalshi/tickers"
import { saveOwnPrice } from "../../app/api/bot/service"
import { saveAccount } from "../../app/api/settings/service"
import {
  deleteStrategies,
  restoreStrategies,
  strategiesMeant,
} from "../../app/strategies/deleted"
import { isStrategyRef, type StrategyRef } from "../../app/strategies/names"
import { EFFORT_NAMES } from "../../lib/agent/provider"
import { commit, readSetup } from "../../lib/backtest/server/service"
import {
  orderCredentials,
  readCredentials,
  saveCredential,
  savingWith,
} from "../agent/credentials"
import { accountOf, reactionOf, ruleMeant, runHere } from "./backtests"
import { type Changes, no, yes } from "./handler"
import { botChanges } from "./bot-changes"
import type { botListChanges } from "./bot-list"
import { detail, plan, ruleDetails } from "./change-words"
import type { factoryChanges } from "./factory"
import type { strategyRecordChanges } from "./strategy-records"
import type { variableModelChanges } from "./variable-models"

/** Whether a change to the agent's settings is more than another order of its keys. */
const changesModel = ({
  model,
  effort,
}: {
  model?: string | undefined
  effort?: string | null | undefined
}): boolean => model !== undefined || effort !== undefined

/** The registry has checked their form already. */
const refsOf = (names: readonly string[]): StrategyRef[] =>
  names.filter(isStrategyRef)

/** Every change but those that `candidates.ts`, `watch-judge.ts`, `gap-scan.ts`, `factory.ts`, `variable-models.ts`, `search.ts`, `experiments.ts`, `bot-list.ts`, `issues.ts`, `users.ts`, `artifacts.ts`, `sharing.ts`, `statement.ts` and `coding.ts` hold beside their readers, and those of the Lab's store. */
export const changes: Omit<
  Changes,
  | "candidate_write"
  | "watch_judge"
  | "gap_scan_switch"
  | keyof typeof factoryChanges
  | "search_set"
  | "strategy_share"
  | "shared_strategy_start"
  | "shared_strategy_stop"
  | Extract<keyof Changes, `user_${string}`>
  | Extract<keyof Changes, `experiment_${string}`>
  | keyof typeof strategyRecordChanges
  | keyof typeof variableModelChanges
  | keyof typeof botListChanges
  | Extract<
      keyof Changes,
      | `coding_${string}`
      | `session_${string}`
      | `conversation_${string}`
      | `issue_${string}`
      | `artifact_${string}`
      | `statement_${string}`
    >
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
        { ...input, account: accountOf(input.account) },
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
    prepare: ({ falseAlarms, mailWhenInDoubt }) =>
      Promise.resolve(
        plan(
          "Change your settings. The watch follows them.",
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
    async run({ falseAlarms, mailWhenInDoubt }, { tools, viewer }) {
      const answer = await saveAccount(
        { ...tools, viewer },
        {
          values: {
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
    async prepare({ order, ...input }, { tools, viewer }) {
      const at = { ...tools, viewer }
      const asked = await savingWith(input, at)
      if (!asked.ok) return asked
      const { name, model, effort } = asked.value
      const nameOf = new Map(
        (await readCredentials(at)).map((one) => [one.id, one.name])
      )
      return plan(
        "Change which model answers for the agent, from the next message on.",
        ...(changesModel(input)
          ? [
              detail("Key", name),
              detail("Model", model),
              detail(
                "Effort",
                effort === null ? "Not sent" : EFFORT_NAMES[effort]
              ),
            ]
          : []),
        ...(order === undefined
          ? []
          : [
              detail(
                "Used first",
                order.map((id) => nameOf.get(id) ?? id).join(", then ")
              ),
            ])
      )
    },
    async run({ order, ...input }, { tools, viewer }) {
      const at = { ...tools, viewer }
      if (order !== undefined) {
        const ordered = await orderCredentials(at, order)
        if (!ordered.ok) return ordered
      }
      if (changesModel(input)) {
        const asked = await savingWith(input, at)
        if (!asked.ok) return asked
        const saved = await saveCredential(at, asked.value)
        if (!saved.ok) return saved
      }
      return yes("It counts from the next message on.")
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
