/**
 * Backtests on the server. The Backtest page replays a rule in the browser, and the agent,
 * MCP and the CLI have no browser, so the same code runs here on the same days. The
 * service counts every run and keeps the locked days shut, whoever asks.
 */
import type { Rule } from "@ktrader/core"
import { findVersion, versionName } from "@ktrader/core/strategy/catalog"

import { ruleOf } from "../../app/strategies/names"
import type { DatasetView, SavedRuleView } from "../../lib/backtest/api"
import type { FromWorker } from "../../lib/backtest/messages"
import { runTicket } from "../../lib/backtest/run"
import {
  finishRun,
  readDay,
  readSetup,
  startRun,
} from "../../lib/backtest/server/service"
import type { Answer } from "../http"

import { type Context, no, type Readers, yes } from "./handler"
import { at, inCents, plainRule, plainStats } from "./plain"

const NEWEST_RUNS = 20

const plainDataset = (one: DatasetView) => ({
  id: one.info.id,
  title: one.info.title,
  contracts: one.info.kind,
  markets: one.info.markets,
  openDays: one.days.filter(({ locked }) => !locked).length,
  firstOpenDay: one.days.find(({ locked }) => !locked)?.day ?? null,
  lastOpenDay: one.days.filter(({ locked }) => !locked).at(-1)?.day ?? null,
  lockedDays: one.days.filter(({ locked }) => locked).length,
  lockedWeeksOpen: at(one.opensTs),
  runsThatCount: one.tries,
  isRecordDamaged: one.damaged,
  newestRuns: one.runs.slice(0, NEWEST_RUNS).map((run) => ({
    time: at(run.ts),
    rule: plainRule(run.rule),
    isLockedLook: run.locked,
    end:
      run.end?.kind === "result"
        ? { verdict: run.end.verdict, ...plainStats(run.end.stats) }
        : (run.end?.problem ?? "It did not report back."),
  })),
})

const plainSaved = (one: SavedRuleView) => ({
  id: one.id,
  ref: `saved:${one.id}`,
  name: one.name,
  rule: plainRule(one.rule),
  committed: at(one.committedTs),
})

/** The rule that a request means: a new one, or one with a name. */
export async function ruleMeant(
  { strategy, rule }: { strategy?: string; rule?: Rule },
  { tools }: Context
): Promise<Answer<{ rule: Rule; name: string }>> {
  if ((strategy === undefined) === (rule === undefined))
    return no(400, "bad_request", "Give either strategy or rule, not both.")
  if (rule !== undefined) return yes({ rule, name: "A new rule" })
  const ref = strategy ?? ""
  const found = await ruleOf(ref, await tools.bot("paper"))
  if (found === null)
    return no(404, "no_such_strategy", "There is no strategy with this name.")
  const version = findVersion(ref.replace(/^version:/, ""))
  return yes({
    rule: found,
    name: version ? versionName(version) : "A rule of your own",
  })
}

type Reaction = { kind: "bot" | "hand"; delayMs: number }
export const reactionOf = ({
  by,
  reactionSeconds,
}: {
  by: Reaction["kind"]
  reactionSeconds: number
}): Reaction => ({ kind: by, delayMs: Math.round(reactionSeconds * 1_000) })

/** Starts a run, replays it here and reports how it ended. */
export async function runHere(
  request: Parameters<typeof startRun>[1],
  { tools: { backtest } }: Context
): Promise<Answer<object>> {
  const started = await startRun(backtest, request)
  if (!started.ok) return started
  const ticket = started.value
  const { run, dataset, days } = ticket
  const ends: Extract<FromWorker, { type: "done" | "failed" }>[] = []
  await runTicket(ticket, {
    async loadDay({ name }) {
      const day = await readDay(backtest, dataset.id, name, run.id)
      if (!day.ok) throw new Error(day.refusal.error)
      return day.value.body
    },
    post(message) {
      if (message.type === "done" || message.type === "failed")
        ends.push(message)
    },
  })
  const [end] = ends
  if (end?.type !== "done") {
    const problem = end?.problem ?? "The run ended without a result."
    await finishRun(backtest, run.id, {
      datasetId: dataset.id,
      end: { kind: "problem", problem },
    })
    return no(422, "no_result", problem)
  }
  const { result, bar } = end
  // The result counts from here on, so it is written down before anybody sees it.
  const saved = await finishRun(backtest, run.id, {
    datasetId: dataset.id,
    end: { kind: "result", stats: result.all, verdict: result.verdict },
  })
  return yes({
    dataset: dataset.title,
    rule: plainRule(run.rule),
    days: days.length,
    isLockedLook: run.locked,
    verdict: result.verdict,
    runsSoFar: bar.tries,
    neededCentsAboveZero: inCents(bar.margin),
    isAboveThat: bar.clears,
    all: plainStats(result.all),
    firstHalf: plainStats(result.firstHalf),
    secondHalf: plainStats(result.secondHalf),
    byMonth: result.byMonth.map(({ month, stats }) => ({
      month,
      ...plainStats(stats),
    })),
    unfilledOrders: result.unfilled,
    ignoredInputs: result.ignored ?? [],
    eventsMissingFromTheData: run.missing?.events ?? null,
    isSaved: saved.ok,
  })
}

export const backtestReaders: Pick<Readers, "backtest_setup" | "backtest_run"> =
  {
    async backtest_setup(_, { tools }) {
      const { missing, problems, datasets, rules } = await readSetup(
        tools.backtest
      )
      return yes({
        missing,
        problems,
        datasets: datasets.map(plainDataset),
        savedRules: rules.map(plainSaved),
      })
    },

    async backtest_run(input, context) {
      const meant = await ruleMeant(input, context)
      if (!meant.ok) return meant
      const { datasets } = await readSetup(context.tools.backtest)
      const dataset = datasets.find(({ info }) => info.id === input.dataset)
      if (!dataset)
        return no(
          404,
          "no_dataset",
          "There is no data with this id. backtest_setup lists what there is."
        )
      const days = dataset.days
        .filter(({ locked }) => !locked)
        .slice(-input.lastDays)
      return runHere(
        {
          datasetId: input.dataset,
          locked: false,
          rule: meant.value.rule,
          reaction: reactionOf(input),
          from: (days[0]?.to ?? 1) - 1,
          to: days.at(-1)?.to ?? 1,
        },
        context
      )
    },
  }
