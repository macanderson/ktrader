"use client"

import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import { describeRule } from "@ktrader/core/rules/describe"
import * as React from "react"

import { TestedStrategy } from "@/components/strategy-results/tested"
import type { BacktestData, TriedRuns } from "@/components/views/backtest"
import { BacktestView } from "@/components/views/backtest"
import { checkAccount, sameAccount } from "@/lib/backtest/account"
import type {
  BacktestSetup,
  DatasetView,
  SavedRuleView,
} from "@/lib/backtest/api"
import { createApi } from "@/lib/backtest/client"
import { checkDraft, daysWords } from "@/lib/backtest/draft"
import { sizesNote } from "@/lib/backtest/left-out-sizes"
import type { Settings } from "@/lib/backtest/settings"
import {
  lockSteps,
  openRequest,
  REACTIONS,
  ruleChoices,
  settingsFor,
  settingsWith,
  sourceOf,
} from "@/lib/backtest/settings"
import type { BenchOptions, Outcome } from "@/lib/backtest/store"
import { createBench } from "@/lib/backtest/store"
import { strategyOf } from "@/lib/backtest/results"
import { ownerFetch } from "@/lib/owner/leave"

import { TrustChecks } from "./checks"
import { Controls } from "./controls"
import { EdgePanel } from "./edge"
import { LockedWeeks } from "./locked-weeks"

/** What the page says when there is nothing to run a test on. */
function emptyWords({ missing, problems }: BacktestSetup) {
  const [problem] = problems
  if (missing.includes("file_storage"))
    return {
      title: "No data to test on",
      description:
        "A test replays a rule over past contracts. They are kept in file storage, and this server has none. Set DOCUMENTS_BUCKET on the server and restart it: the history job then adds the finished days by itself.",
    }
  if (problem)
    return { title: "The data could not be read", description: problem }
  return {
    title: "No past contracts yet",
    description:
      "A test replays a rule over past contracts, and the history job has not published any. It runs four times an hour and adds the finished days. If this stays empty, check that the scheduled jobs are switched on.",
  }
}

const tried = ({ runs, tries }: DatasetView): TriedRuns => ({
  list: runs.map(({ id, ts, rule, locked, missing, onServer, end }) => ({
    id,
    ts,
    rule,
    locked,
    missing,
    onServer,
    outcome:
      end?.kind === "result"
        ? { stats: end.stats, verdict: end.verdict, account: end.account }
        : null,
  })),
  count: tries,
})

/** The last result, as the view shows it. */
function dataOf(
  { ticket, result, bar, noMoney, fewerDays }: Outcome,
  rules: readonly SavedRuleView[]
): BacktestData {
  const { dataset, days, run } = ticket
  const traded = days.filter(({ locked }) => locked === run.locked)
  const [first, last] = [traded[0]?.day, traded.at(-1)?.day]
  return {
    dataset: {
      title: dataset.title,
      from: dataset.from,
      to: dataset.to,
      days:
        first && last
          ? `${run.locked ? "the locked weeks, " : ""}${daysWords(first, last)}`
          : undefined,
    },
    daysRead: traded.map(({ day }) => day),
    result,
    strategy: strategyOf(run.rule, rules),
    missing: run.missing,
    trials: [],
    bar,
    noMoney,
    sizesLeftOut: sizesNote(dataset.id) ?? undefined,
    fewerDays,
    hasLocked: dataset.lockedFrom < dataset.to,
  }
}

/** The Backtest page once the server has said what there is to test on. */
export function Bench({
  setup,
  notice,
  rule: named = null,
  tools,
}: {
  setup: BacktestSetup
  /** What this deployment is missing, for the page without data. */
  notice: React.ReactNode
  /** The rule that the address asks for: `version:<id>` or `saved:<id>`. */
  rule?: string | null
  /** The server and the worker of a page without either: the practice mode. */
  tools?: Pick<BenchOptions, "api" | "createWorker">
}) {
  const [bench] = React.useState(() =>
    createBench({
      setup,
      api: createApi(ownerFetch),
      createWorker: () =>
        new Worker(
          new URL("../../lib/backtest/backtest.worker.ts", import.meta.url),
          { type: "module" }
        ),
      origin: () => window.location.origin,
      ...tools,
    })
  )
  const state = React.useSyncExternalStore(
    bench.subscribe,
    bench.get,
    bench.get
  )
  const { datasets, rules, gone, missing, problems } = state.setup
  const [settings, setSettings] = React.useState<Settings | null>(() => {
    const asked = named && settingsWith(named, setup.datasets, setup.rules)
    if (asked) return asked
    for (const dataset of setup.datasets) {
      const first = settingsFor(dataset, setup.rules, setup.gone)
      if (first) return first
    }
    return null
  })
  // The page outlives a change of its address, so another link to it names another rule here.
  // A run that is under way goes on.
  const [namedBefore, setNamedBefore] = React.useState(named)
  if (named !== namedBefore) {
    setNamedBefore(named)
    const asked =
      named &&
      (settingsWith(named, datasets, rules) ??
        // A rule that was saved since this page first asked is only in the newer answer.
        settingsWith(named, datasets, setup.rules))
    if (asked) setSettings(asked)
  }
  /** Where the progress of a run stands, and what became of it. */
  const runRow = React.useRef<HTMLDivElement>(null)
  const dataset = datasets.find(({ info }) => info.id === settings?.datasetId)
  if (!settings || !dataset)
    return (
      <BacktestView
        data={null}
        setup={notice}
        empty={emptyWords(state.setup)}
      />
    )

  const { rule } = checkDraft(settings.draft)
  const made = openRequest(settings, dataset)
  const steps = lockSteps(dataset, rules, rule)
  const choices = ruleChoices(dataset, rules, gone)
  const picked = choices.find(
    ({ value }) => value === sourceOf(settings, choices)
  )
  const { outcome, progress } = state
  const used = outcome?.result.account?.settings
  const canRecount =
    made.ok &&
    outcome !== null &&
    !outcome.ticket.run.locked &&
    (used
      ? !sameAccount(used, made.account)
      : // The size asked for more than the data has, and another one may not.
        outcome.noMoney !== undefined &&
        made.account.money.sizing.kind !== "kelly")
  return (
    <BacktestView
      data={outcome ? dataOf(outcome, rules) : null}
      empty={
        dataset.damaged
          ? {
              title: "The record of runs cannot be read",
              description: `Every run on this data is counted in a file, and that file is damaged. A new run cannot be counted, so none starts. Repair or remove "backtest/…/${dataset.info.id}.json" in file storage, then load the page again.`,
            }
          : undefined
      }
      draft={rule}
      runs={tried(dataset)}
      onOpen={
        progress.phase === "idle"
          ? (run) => {
              void bench.open(run)
              // Its result and how it stands are further up the page.
              runRow.current?.scrollIntoView({ block: "start" })
            }
          : null
      }
      trading={
        outcome &&
        !tools && (
          <TestedStrategy
            rule={outcome.result.rule}
            saved={outcome.saved === "saved"}
          />
        )
      }
      checks={
        outcome && (
          <>
            <TrustChecks
              checks={outcome.checks}
              verdict={outcome.result.verdict}
            />
            <EdgePanel checks={outcome.checks} />
          </>
        )
      }
      controls={
        <div className="grid min-w-0 gap-4">
          {problems.map((problem) => (
            <p
              key={problem}
              role="alert"
              className="rounded-xl border bg-card p-4 text-ui"
            >
              {problem}
            </p>
          ))}
          <Controls
            datasets={datasets}
            dataset={dataset}
            rules={rules}
            gone={gone}
            settings={settings}
            onSettings={setSettings}
            problem={made.ok ? null : made.problem}
            progress={progress}
            note={state.note}
            saved={outcome?.saved ?? null}
            runRow={runRow}
            onRun={() => {
              if (made.ok) void bench.start(made.request, made.account)
            }}
            onServer={() => {
              if (made.ok && !made.request.locked)
                void bench.startOnServer(made.request, made.account)
            }}
            onRecount={canRecount ? () => bench.recount(made.account) : null}
            onStop={bench.stop}
            onSaveAgain={() => void bench.saveAgain()}
          />
        </div>
      }
      lock={
        <LockedWeeks
          dataset={dataset}
          rule={rule}
          steps={steps}
          name={picked?.label ?? (rule ? describeRule(rule).slice(0, 80) : "")}
          hasDatabase={!missing.includes("database")}
          isBusy={progress.phase !== "idle"}
          onCommit={(name) =>
            rule
              ? bench.commit({ name, rule })
              : Promise.resolve("The rule in the settings cannot run yet.")
          }
          onLook={(ruleId) => {
            const money = checkAccount(settings.account)
            void bench.start(
              {
                datasetId: dataset.info.id,
                locked: true,
                ruleId,
                reaction: REACTIONS[settings.reaction],
              },
              // The look is there once, so a number that is half typed does not cost its money result.
              money.ok ? money.account : DEFAULT_ACCOUNT
            )
            // The look is asked for further down the page. Its progress, its Stop button and a refusal are up here.
            runRow.current?.scrollIntoView({ block: "start" })
          }}
        />
      }
    />
  )
}
