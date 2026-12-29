"use client"

import type { Sizing } from "@ktrader/core"
import { Button } from "@ktrader/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@ktrader/ui/components/progress"
import type { Choice } from "@ktrader/ui/kit/field"
import { NumberField, SelectField, TextField } from "@ktrader/ui/kit/field"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { delay } from "@ktrader/ui/lib/format"
import {
  ChevronDownIcon,
  CircleAlertIcon,
  PlayIcon,
  SquareIcon,
} from "lucide-react"
import * as React from "react"

import type { DatasetView, SavedRuleView } from "@/lib/backtest/api"
import {
  checkDraft,
  daysWords,
  openDays,
  valueAt,
  withSize,
  withValue,
} from "@/lib/backtest/draft"
import { missingEventsOf, missingWords } from "@/lib/backtest/missing"
import type { RunProblem, Settings } from "@/lib/backtest/settings"
import {
  CHANGED,
  megabytes,
  REACTIONS,
  ruleChoices,
  settingsFor,
  sourceOf,
  withRule,
} from "@/lib/backtest/settings"
import type {
  Note,
  Outcome,
  Progress as RunProgress,
} from "@/lib/backtest/store"

import { RuleForm } from "./rule-form"

const SIZES: Choice<Sizing["kind"]>[] = [
  { value: "contracts", label: "A number of contracts" },
  { value: "dollars", label: "An amount in dollars" },
  { value: "kelly", label: "A share of the Kelly stake" },
]

const counted = (count: number, one: string, many: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

/** The settings of a run, the button that starts it, and how far it is. */
export function Controls({
  datasets,
  dataset,
  rules,
  settings,
  onSettings,
  problem,
  progress,
  note,
  saved,
  runRow,
  onRun,
  onStop,
  onSaveAgain,
}: {
  datasets: readonly DatasetView[]
  dataset: DatasetView
  rules: readonly SavedRuleView[]
  settings: Settings
  onSettings: (settings: Settings) => void
  /** Why a run cannot start with these settings. */
  problem: RunProblem | null
  progress: RunProgress
  note: Note | null
  /** Whether the server has the result that is shown. */
  saved: Outcome["saved"] | null
  /** The part with the button, the progress and what became of the run, for a run that is started elsewhere on the page. */
  runRow?: React.Ref<HTMLDivElement>
  onRun: () => void
  onStop: () => void
  onSaveAgain: () => void
}) {
  const [isRuleOpen, setRuleOpen] = React.useState(false)
  const { draft } = settings
  const { problems } = checkDraft(draft)
  const choices = ruleChoices(dataset, rules)
  const source = sourceOf(settings, choices)
  const picked = choices.find(({ value }) => value === source)
  const open = openDays(dataset)
  const [first, last] = [open[0]?.day, open.at(-1)?.day]
  const change = (path: string, value: unknown): void =>
    onSettings({ ...settings, draft: withValue(draft, path, value) })
  const size = (path: string, label: string, unit?: string, hint?: string) => {
    const value = valueAt(draft, path)
    return (
      <NumberField
        label={label}
        unit={unit}
        hint={hint}
        value={typeof value === "number" ? value : null}
        error={problems.get(path)}
        onChange={(next) => change(path, next)}
      />
    )
  }
  const dayProblem = (field: "firstDay" | "lastDay"): string | undefined =>
    problem?.field === field ? problem.text : undefined

  return (
    <section
      aria-label="Test settings"
      className="@container/settings rounded-xl border bg-card p-5 md:p-7"
    >
      <div className="grid gap-x-6 gap-y-5 @2xl/settings:grid-cols-2 @5xl/settings:grid-cols-4">
        <SelectField
          label="Data"
          choices={datasets.map(({ info }) => ({
            value: info.id,
            label: info.title,
          }))}
          value={dataset.info.id}
          hint={`${counted(open.length, "open day", "open days")}, ${counted(dataset.days.length - open.length, "locked", "locked")}`}
          onChange={(id) => {
            const next = datasets.find(({ info }) => info.id === id)
            const fresh = next && settingsFor(next, rules)
            if (fresh) onSettings({ ...fresh, reaction: settings.reaction })
          }}
        />
        <SelectField
          label="Rule"
          choices={[
            ...(source === CHANGED
              ? [{ value: CHANGED, label: "As set below" }]
              : []),
            ...choices.map(({ value, label, group }) => ({
              value,
              label,
              group,
            })),
          ]}
          value={source}
          hint={
            picked?.note ??
            (source === CHANGED
              ? "Changed since it was picked. It is spelled out beside the result."
              : undefined)
          }
          onChange={(value) =>
            onSettings(
              withRule(
                settings,
                choices.find((choice) => choice.value === value)
              )
            )
          }
        />
        <TextField
          label="First day"
          type="date"
          value={settings.firstDay}
          min={first}
          max={last}
          error={dayProblem("firstDay")}
          hint={
            first && last
              ? `Open days: ${daysWords(first, last)}, in UTC.`
              : "This data has no open days yet."
          }
          onChange={(firstDay) => onSettings({ ...settings, firstDay })}
        />
        <TextField
          label="Last day"
          type="date"
          value={settings.lastDay}
          min={first}
          max={last}
          error={dayProblem("lastDay")}
          hint="Both days are part of the run."
          onChange={(lastDay) => onSettings({ ...settings, lastDay })}
        />
        <SelectField
          label="Size of an order"
          choices={SIZES}
          value={draft.size.kind}
          onChange={(kind) =>
            onSettings({ ...settings, draft: withSize(draft, kind) })
          }
        />
        {draft.size.kind === "contracts" && size("size.contracts", "Contracts")}
        {draft.size.kind === "dollars" && size("size.dollars", "Dollars", "$")}
        {draft.size.kind === "kelly" && (
          <div className="grid grid-cols-2 gap-x-4 gap-y-5">
            {size("size.fraction", "Share")}
            {size("size.bankroll", "Bankroll", "$")}
            {size("size.cap", "At most", "$", "An order. Empty for no limit.")}
          </div>
        )}
        <div className="grid min-w-0 content-start gap-1.5 @5xl/settings:col-span-2">
          <p className="text-sm text-ui leading-none font-medium text-soft">
            Orders are placed
          </p>
          <Segmented
            label="Who places the orders"
            segments={[
              { value: "bot", label: "By the bot" },
              { value: "hand", label: "By hand" },
            ]}
            value={settings.reaction}
            onChange={(reaction) => onSettings({ ...settings, reaction })}
            className="justify-self-start"
          />
          <p className="text-xs text-muted-foreground">
            {delay(REACTIONS[settings.reaction].delayMs)} pass between the
            signal and the order.
          </p>
        </div>
      </div>

      <Collapsible open={isRuleOpen} onOpenChange={setRuleOpen}>
        <CollapsibleTrigger
          render={<Button variant="outline" className="mt-6 touch-target" />}
        >
          {isRuleOpen ? "Hide the rule's settings" : "Change the rule"}
          <ChevronDownIcon
            data-icon="inline-end"
            className={isRuleOpen ? "rotate-180" : undefined}
          />
        </CollapsibleTrigger>
        <CollapsibleContent className="mt-6 border-t pt-6">
          <RuleForm
            draft={draft}
            problems={problems}
            onChange={(next) => onSettings({ ...settings, draft: next })}
          />
        </CollapsibleContent>
      </Collapsible>

      <div ref={runRow} className="mt-6 grid scroll-mt-20 gap-4 border-t pt-5">
        <RunRow
          dataset={dataset}
          settings={settings}
          problem={problem}
          progress={progress}
          onRun={onRun}
          onStop={onStop}
        />
        {note && <RunNote note={note} />}
        {saved !== null && saved !== "saved" && (
          <Saving saved={saved} onSaveAgain={onSaveAgain} />
        )}
      </div>
    </section>
  )
}

function RunRow({
  dataset,
  settings,
  problem,
  progress,
  onRun,
  onStop,
}: {
  dataset: DatasetView
  settings: Settings
  problem: RunProblem | null
  progress: RunProgress
  onRun: () => void
  onStop: () => void
}) {
  if (progress.phase === "idle") {
    const isPicked = ({ day }: { day: string }): boolean =>
      day >= settings.firstDay && day <= settings.lastDay
    const days = openDays(dataset).filter(isPicked)
    const missing = missingEventsOf(
      days,
      dataset.emptyDays.filter((day) => !day.locked && isPicked(day))
    )
    const contracts = days.reduce((sum, day) => sum + day.markets, 0)
    const bytes = days.reduce((sum, day) => sum + day.bytes, 0)
    return (
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Button
          size="lg"
          onClick={onRun}
          disabled={problem !== null}
          className="touch-target"
        >
          <PlayIcon data-icon="inline-start" />
          Run the test
        </Button>
        <p className="min-w-0 flex-1 basis-64 text-ui text-muted-foreground">
          {problem?.field === "rule"
            ? `The rule cannot run yet. ${problem.text}`
            : problem
              ? "Pick the days of the run first."
              : `${counted(days.length, "day", "days")}, ${counted(contracts, "contract", "contracts")}, ${megabytes(bytes)} to load. This will be run number ${(dataset.tries + 1).toLocaleString("en-US")} on this data.`}
        </p>
        {!problem &&
          missingWords(missing).map((text) => (
            <p key={text} className="basis-full text-ui">
              {text}
            </p>
          ))}
      </div>
    )
  }
  const stop = (
    <Button
      size="lg"
      variant="outline"
      onClick={onStop}
      className="touch-target"
    >
      <SquareIcon data-icon="inline-start" />
      Stop
    </Button>
  )
  const bar =
    "min-w-0 flex-1 basis-64 [&_[data-slot=progress-indicator][data-indeterminate]]:w-full [&_[data-slot=progress-indicator][data-indeterminate]]:animate-pulse"
  if (progress.phase === "loading") {
    const { loaded, total, days, ofDays } = progress
    return (
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        {stop}
        <Progress
          value={total === 0 ? 100 : (100 * loaded) / total}
          className={bar}
        >
          <ProgressLabel>
            Loading the data: {days.toLocaleString("en-US")} of{" "}
            {counted(ofDays, "day", "days")}
          </ProgressLabel>
          <ProgressValue>
            {() => `${megabytes(loaded)} of ${megabytes(total)}`}
          </ProgressValue>
        </Progress>
      </div>
    )
  }
  const contracts =
    progress.phase === "running"
      ? progress.ticket.days.reduce((sum, day) => sum + day.markets, 0)
      : null
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
      {stop}
      <Progress value={null} className={bar}>
        <ProgressLabel>
          {contracts === null
            ? progress.phase === "starting" && progress.locked
              ? "Asking the server for the locked weeks"
              : "Asking the server for the data"
            : `Replaying the rule on ${counted(contracts, "contract", "contracts")}`}
        </ProgressLabel>
        <ProgressValue>
          {() =>
            contracts === null ? "" : "The page stays free for other things"
          }
        </ProgressValue>
      </Progress>
    </div>
  )
}

const NOTE_TITLES: Record<Note["kind"], string> = {
  refused: "The run did not start",
  failed: "The run did not finish",
  stopped: "The run was stopped",
}

function RunNote({ note: { kind, text, lookUsed } }: { note: Note }) {
  return (
    <div
      role={kind === "stopped" ? "status" : "alert"}
      className="flex gap-3 rounded-xl border bg-background p-4 text-ui"
    >
      <CircleAlertIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="min-w-0">
        <p className="font-medium">{NOTE_TITLES[kind]}</p>
        <p className="text-muted-foreground">
          {kind === "stopped" ? "It does not count as a try." : text}{" "}
          {lookUsed &&
            "This was the rule's one look at the locked weeks, and it is used up."}
        </p>
      </div>
    </div>
  )
}

function Saving({
  saved,
  onSaveAgain,
}: {
  saved: "saving" | { problem: string }
  onSaveAgain: () => void
}) {
  if (saved === "saving")
    return (
      <p role="status" className="text-ui text-muted-foreground">
        Saving the result.
      </p>
    )
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-x-5 gap-y-3 rounded-xl border bg-background p-4 text-ui"
    >
      <div className="min-w-0 flex-1 basis-64">
        <p className="font-medium">The result below is not saved</p>
        <p className="text-muted-foreground">
          {saved.problem} The run was counted when it started.
        </p>
      </div>
      <Button variant="outline" onClick={onSaveAgain} className="touch-target">
        Save it again
      </Button>
    </div>
  )
}
