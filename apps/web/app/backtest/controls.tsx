"use client"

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
import { Explain } from "@ktrader/ui/kit/explain"
import {
  NumberField,
  SelectField,
  SwitchField,
  TextField,
} from "@ktrader/ui/kit/field"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { delay, timeOfDay } from "@ktrader/ui/lib/format"
import {
  ChevronDownIcon,
  CircleAlertIcon,
  PlayIcon,
  ServerIcon,
  SquareIcon,
} from "lucide-react"
import * as React from "react"

import type { AccountDraft } from "@/lib/backtest/account"
import { checkAccount } from "@/lib/backtest/account"
import type { DatasetView, SavedRuleView } from "@/lib/backtest/api"
import { checkDraft, daysWords, openDays } from "@/lib/backtest/draft"
import { missingEventsOf, missingWords } from "@/lib/backtest/missing"
import type { RunProblem, Settings } from "@/lib/backtest/settings"
import {
  CHANGED,
  megabytes,
  REACTIONS,
  ruleChoices,
  sourceOf,
  withDataset,
  withRule,
} from "@/lib/backtest/settings"
import type {
  Note,
  Outcome,
  Progress as RunProgress,
} from "@/lib/backtest/store"
import { noteWords } from "@/lib/backtest/store"

import {
  HALF_LIFE_FIELD,
  PRIOR_ORDERS_FIELD,
  SIZING_FIELDS,
  SIZING_KINDS,
} from "@/app/bot/money"

import { RuleForm } from "./rule-form"

const counted = (count: number, one: string, many: string): string =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`

/**
 * What the account starts with, how a trade is sized, the largest order, and whether
 * the stakes follow the measured edge. The names of the sizes and of the measured
 * edge are the bot's own.
 */
function MoneyFields({
  account,
  onChange,
}: {
  account: AccountDraft
  onChange: (account: AccountDraft) => void
}) {
  const checked = checkAccount(account)
  const problems = checked.ok ? null : checked.problems
  const { sizing, amounts } = account
  const field = SIZING_FIELDS[sizing]
  return (
    <>
      <NumberField
        label="Start with"
        unit="$"
        hint="What the account holds before the first trade."
        value={account.start}
        error={problems?.start}
        onChange={(start) => onChange({ ...account, start })}
      />
      <SelectField
        label="Size of each trade"
        choices={SIZING_KINDS.map((kind) => ({
          value: kind,
          label: SIZING_FIELDS[kind].choice,
        }))}
        value={sizing}
        hint="The bot has the same choices."
        onChange={(kind) => onChange({ ...account, sizing: kind })}
      />
      <NumberField
        // Each way to size has a number of its own, and what was typed for one is not typed for another.
        key={sizing}
        label={field.label}
        unit={field.unit ?? undefined}
        hint={field.hint}
        value={amounts[sizing]}
        error={problems?.amount}
        onChange={(amount) =>
          onChange({ ...account, amounts: { ...amounts, [sizing]: amount } })
        }
      />
      <NumberField
        label="Largest order"
        unit="contracts"
        hint="The most that one order buys. Empty for no limit."
        value={account.mostContracts}
        error={problems?.mostContracts}
        onChange={(mostContracts) => onChange({ ...account, mostContracts })}
      />
      {/* Only a size by the edge follows the measured edge. The other sizes are the ones that were typed. */}
      {sizing === "kelly" && (
        <SwitchField
          label="Let the stake follow the measured edge"
          hint="As the bot does. The test holds what its own trades made so far against what the rule expected of them, and multiplies each stake by the share that arrived, from 0% to 100%."
          checked={account.follows}
          onChange={(follows) => onChange({ ...account, follows })}
          className="@2xl/settings:col-span-2"
        />
      )}
      {sizing === "kelly" && account.follows && (
        <>
          <NumberField
            label={PRIOR_ORDERS_FIELD.label}
            hint={PRIOR_ORDERS_FIELD.hint}
            value={account.priorOrders}
            error={problems?.priorOrders}
            onChange={(priorOrders) => onChange({ ...account, priorOrders })}
          />
          <NumberField
            label={HALF_LIFE_FIELD.label}
            hint={HALF_LIFE_FIELD.hint}
            value={account.halfLifeDays}
            error={problems?.halfLifeDays}
            onChange={(halfLifeDays) => onChange({ ...account, halfLifeDays })}
          />
        </>
      )}
    </>
  )
}

/** The settings of a run, the button that starts it, and how far it is. */
export function Controls({
  datasets,
  dataset,
  rules,
  gone,
  settings,
  onSettings,
  problem,
  progress,
  note,
  saved,
  runRow,
  onRun,
  onServer,
  onRecount,
  onStop,
  onSaveAgain,
}: {
  datasets: readonly DatasetView[]
  dataset: DatasetView
  rules: readonly SavedRuleView[]
  /** `BacktestSetup.gone`. */
  gone: readonly string[]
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
  /** Hands the same test to the server. */
  onServer: () => void
  /** Works the last result out again with the money in the form. Null when that would change nothing. */
  onRecount: (() => void) | null
  onStop: () => void
  onSaveAgain: () => void
}) {
  const [isRuleOpen, setRuleOpen] = React.useState(false)
  const { draft } = settings
  const { problems } = checkDraft(draft)
  const choices = ruleChoices(dataset, rules, gone)
  const source = sourceOf(settings, choices)
  const picked = choices.find(({ value }) => value === source)
  const open = openDays(dataset)
  const [first, last] = [open[0]?.day, open.at(-1)?.day]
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
          fact={[
            counted(open.length, "open day", "open days"),
            ...(open.length < dataset.days.length
              ? [`${dataset.days.length - open.length} locked`]
              : []),
          ].join(", ")}
          onChange={(id) => {
            const next = datasets.find(({ info }) => info.id === id)
            if (next) onSettings(withDataset(settings, next, rules, gone))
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
          hint={picked?.note}
          fact={source === CHANGED && "Changed since it was picked"}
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
            first &&
            last &&
            `Open days: ${daysWords(first, last)}, in UTC. The first and the last day are both part of the run.${dataset.isComplete === false ? " ktrader adds older days by itself." : ""}`
          }
          fact={!first && "This data has no open days yet"}
          onChange={(firstDay) => onSettings({ ...settings, firstDay })}
        />
        <TextField
          label="Last day"
          type="date"
          value={settings.lastDay}
          min={first}
          max={last}
          error={dayProblem("lastDay")}
          onChange={(lastDay) => onSettings({ ...settings, lastDay })}
        />
        {first &&
          last &&
          (settings.firstDay !== first || settings.lastDay !== last) && (
            <Button
              variant="outline"
              className="self-end justify-self-start touch-target"
              onClick={() =>
                onSettings({ ...settings, firstDay: first, lastDay: last })
              }
            >
              Use all {open.length.toLocaleString("en-US")} open days
            </Button>
          )}
        <MoneyFields
          account={settings.account}
          onChange={(account) => onSettings({ ...settings, account })}
        />
        <div className="grid min-w-0 content-start gap-1.5 @5xl/settings:col-span-2">
          <div className="flex items-center gap-1">
            <p className="text-ui leading-none font-medium text-soft">
              Orders are placed
            </p>
            <Explain about="who places the orders">
              By the bot, {delay(REACTIONS.bot.delayMs)} pass between the signal
              and the order. By hand it is {delay(REACTIONS.hand.delayMs)}.
            </Explain>
          </div>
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
          onServer={onServer}
          onRecount={onRecount}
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
  onServer,
  onRecount,
  onStop,
}: {
  dataset: DatasetView
  settings: Settings
  problem: RunProblem | null
  progress: RunProgress
  onRun: () => void
  onServer: () => void
  onRecount: (() => void) | null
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
    const gaps = missingWords(missing)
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
        <div className="flex items-center gap-1.5">
          <Button
            size="lg"
            variant="outline"
            onClick={onServer}
            disabled={problem !== null}
            className="touch-target"
          >
            <ServerIcon data-icon="inline-start" />
            Run on the server
          </Button>
          <Explain about="a test on the server">
            For a long test. It goes on when you close this page, and its result
            is under Rules tried, behind Open.
          </Explain>
        </div>
        {onRecount && (
          <div className="flex items-center gap-1.5">
            <Button
              size="lg"
              variant="outline"
              onClick={onRecount}
              className="touch-target"
            >
              Use this money on the last result
            </Button>
            <Explain about="other money">
              The money in the settings is not the money of the last result. The
              same test with other money is no new try.
            </Explain>
          </div>
        )}
        <p className="min-w-0 flex-1 basis-64 text-ui text-muted-foreground">
          {problem?.field === "rule"
            ? `The rule cannot run yet. ${problem.text}`
            : problem?.field === "account"
              ? `The money cannot be used yet. ${problem.text}`
              : problem
                ? "Pick the days of the run first."
                : `${counted(days.length, "day", "days")}, ${counted(contracts, "contract", "contracts")}, ${megabytes(bytes)} to load. Run ${(dataset.tries + 1).toLocaleString("en-US")} on this data.`}
        </p>
        {!problem && gaps.length > 0 && (
          <div className="flex basis-full items-center gap-1 text-ui">
            <p>Some events are missing from these days</p>
            <Explain about="the missing events">
              {gaps.map((text) => (
                <p key={text}>{text}</p>
              ))}
            </Explain>
          </div>
        )}
      </div>
    )
  }
  const isOnServer = progress.phase === "on_server"
  const stop = (
    <Button
      size="lg"
      variant="outline"
      onClick={onStop}
      className="touch-target"
    >
      <SquareIcon data-icon="inline-start" />
      {isOnServer ? "Stop waiting" : "Stop"}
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
  if (progress.phase === "on_server" || progress.phase === "opening")
    return (
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        {stop}
        <Progress value={null} className={bar}>
          <ProgressLabel>
            {progress.phase === "opening"
              ? "Asking the server for the result"
              : `Running on the server since ${timeOfDay(progress.startedTs)}`}
          </ProgressLabel>
          <ProgressValue>
            {() =>
              progress.phase === "opening"
                ? ""
                : `Done by ${timeOfDay(progress.endsBy)} at the latest. You can close this page`
            }
          </ProgressValue>
        </Progress>
      </div>
    )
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
              : progress.phase === "starting" && progress.isOnServer
                ? "Handing the test to the server"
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
  left: "The test goes on without this page",
  unopened: "The result could not be opened",
}

function RunNote({ note }: { note: Note }) {
  const { kind } = note
  return (
    <div
      role={kind === "stopped" || kind === "left" ? "status" : "alert"}
      className="flex gap-3 rounded-xl border bg-background p-4 text-ui"
    >
      <CircleAlertIcon
        aria-hidden="true"
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <div className="min-w-0">
        <p className="font-medium">{NOTE_TITLES[kind]}</p>
        <p className="text-muted-foreground">{noteWords(note)}</p>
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
