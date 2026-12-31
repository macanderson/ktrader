"use client"

import type { StopDistance } from "@ktrader/core"
import {
  knowsMoney,
  knowsOpenEnds,
  knowsSets,
  moneyOf,
  ruleOf,
  usesMoney,
} from "@ktrader/core/bot"
import { DEFAULT_MONEY } from "@ktrader/core/money"
import { directionOf } from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Explain } from "@ktrader/ui/kit/explain"
import { SwitchField } from "@ktrader/ui/kit/field"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { decimal, dollars, signedDollars } from "@ktrader/ui/lib/format"
import { ChangeLimits, type SendCommand } from "@/app/bot/actions"
import type { BotReading } from "@/app/bot/api"
import { LIMIT_FIELDS } from "@/app/bot/limits"
import {
  boundWords,
  nextTrades,
  settingsNow,
  sizingWords,
  worthOf,
} from "@/app/bot/money"
import { NextTrades } from "@/app/bot/next-trade"
import { Verdicts } from "@/app/bot/paper-runs"
import { ChangeStrategies } from "@/app/bot/plan-editor"
import { PlanIndexes } from "@/app/bot/plan-indexes"
import { PlanLegs } from "@/app/bot/plan-legs"
import { planEditLines } from "@/app/bot/plan-words"
import { isArmed, paperRunOf } from "@/app/bot/reading"
import { ChangeSettings } from "@/app/bot/settings"
import {
  eachWords,
  edgeWords,
  limitLine,
  momentWords,
  OLD_BOT,
  PAPER_RUN_TERMS,
  paperRunWords,
  SIDE_WORDS,
  strategyNow,
  updateCommand,
} from "@/app/bot/words"
import type { ScoreBook } from "@/app/strategies/picked"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { RuleSummary } from "@/components/views/backtest"
import { useNotificationAccess, useSettings } from "@/lib/live"

const STOP_NAMES: Record<StopDistance["stop"], string> = {
  daily_loss: "Loss in a day",
  total_loss: "Loss in the whole run",
  drawdown: "Fall from the best point",
}

const ROWS = "divide-y rounded-xl border bg-card px-4 text-ui"

export function Stops({ reading, now }: { reading: BotReading; now: number }) {
  const { stops, control, permission } = reading
  const { armedUntil } = control
  const until = ((): string => {
    if (armedUntil === null)
      return isArmed(control, now) ? "Until you stop it" : "None"
    if (permission.ok) return `Ends ${momentWords(armedUntil)}`
    return armedUntil > 0 && armedUntil <= now
      ? `Ran out ${momentWords(armedUntil)}`
      : "None"
  })()
  return (
    <Panel
      title="Distance to each stop"
      explain="What the run may still lose before the bot stops itself"
    >
      {stops === null ? (
        <EmptyState
          size="small"
          title="Not known yet"
          description="The distances are counted from the bot's own books, and no bot has reported."
        />
      ) : (
        <dl className={ROWS}>
          {stops.map(({ stop, limit, left }) => (
            <div
              key={stop}
              className="flex items-baseline justify-between gap-4 py-2.5"
            >
              <dt className="text-muted-foreground">{STOP_NAMES[stop]}</dt>
              <dd className="text-right">
                <span className="figure font-medium">
                  {left > 0 ? `${dollars(left)} left` : "Reached"}
                </span>
                <span className="block text-xs text-muted-foreground tabular-nums">
                  Limit {dollars(limit)}
                </span>
              </dd>
            </div>
          ))}
          <div className="flex items-baseline justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">Permission to trade</dt>
            <dd className="text-right font-medium tabular-nums">{until}</dd>
          </div>
        </dl>
      )}
    </Panel>
  )
}

/** What an older bot cannot do, and the command that brings it up to date. */
function OldBot({
  problem,
  commit,
}: {
  problem: string
  commit: string | null
}) {
  return (
    <div className="grid gap-3">
      <Problems problems={[problem]} />
      <div className="grid gap-2 rounded-xl border bg-card p-4 text-ui">
        <code className="font-mono wrap-anywhere select-all">
          {updateCommand(commit)}
        </code>
        {commit === null && (
          <p className="text-muted-foreground">
            Put the full hash of a commit on main in place of {"<commit>"}.
          </p>
        )}
      </div>
    </div>
  )
}

/**
 * The paper run while the bot's commands hold one: what it has shown so far, and
 * every verdict as it was given. The start of the bot is what begins it and goes on
 * with it.
 */
export function PaperRun({ reading }: { reading: BotReading }) {
  const run = paperRunOf(reading)
  if (run === null) return null
  const { record } = run
  const lines = paperRunWords(run, reading)
  return (
    <Panel
      title="Paper run"
      explain={`One frozen rule and one paper account, judged again and again. ${PAPER_RUN_TERMS}`}
    >
      <div className="grid gap-6 rounded-xl border bg-card p-5 md:p-7">
        <StatRow>
          <StatTile
            label="Orders with a result"
            value={record && decimal(record.totals.orders, 0)}
            note={
              record && `Next verdict at ${decimal(record.nextLook, 0)} orders`
            }
          />
          <StatTile
            label="Profit"
            value={run.isOpen ? signedDollars(run.profit) : null}
            direction={directionOf(run.profit)}
            note={record && eachWords(record.totals)}
          />
          <StatTile
            label="Largest fall"
            value={record && dollars(record.fall)}
            note="From its best point"
          />
        </StatRow>
        {record && <Verdicts verdicts={record.verdicts} />}
        {lines.length > 0 && (
          <div className="grid max-w-[62ch] gap-2 text-ui text-soft">
            {lines.map((line) => (
              <p key={line}>{line}</p>
            ))}
          </div>
        )}
      </div>
    </Panel>
  )
}

/** Set for this device, not for the bot. */
export function BuyAlertSwitch() {
  const [{ botAlerts }, change] = useSettings()
  const access = useNotificationAccess()
  return (
    <SwitchField
      label="Alert me when the bot buys"
      hint={
        access === "denied" || access === "unsupported"
          ? "A sound on this device while this page is open. This browser shows no notifications from ktrader."
          : "A sound on this device while this page is open, and a notification while you look elsewhere."
      }
      checked={botAlerts}
      onChange={(isOn) => change({ botAlerts: isOn })}
      className="rounded-xl border bg-card p-5"
    />
  )
}

/** How the bot sizes its trades and, on paper, its account. Nothing for a plan whose rule names the size itself. */
export function Settings({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  if (!usesMoney(reading.control)) return null
  const { money, limits } = settingsNow(reading)
  const size = sizingWords(money.sizing)
  const least = boundWords("minTrade", money, "None")
  const most = boundWords("maxTrade", money, "No cap")
  const isKnown = knowsMoney(reading.status)
  // What the sizes are worked out from. Null while nobody knows it: real money that the bot has not read yet.
  const worth = worthOf(reading)
  const rule = ruleOf(reading.control)
  return (
    <Panel
      title="Trading settings"
      explain={`${SIDE_WORDS[reading.side]} These settings are yours to change. Only the strategy is fixed.`}
      action={
        isKnown && (
          <ChangeSettings reading={reading} now={now} onCommand={onCommand} />
        )
      }
    >
      {isKnown ? (
        <div className="grid gap-4 rounded-xl border bg-card p-5 md:p-7">
          <StatRow>
            {/* With real money the account is the one at Kalshi. */}
            {reading.side === "paper" && (
              <StatTile
                label="Account started with"
                value={dollars(money.bankroll)}
              />
            )}
            <StatTile label="Trade size" value={size.value} note={size.note} />
            <StatTile
              label="Smallest trade"
              value={least.value}
              note={least.note}
            />
            <StatTile
              label="Largest trade"
              value={most.value}
              note={most.note}
            />
          </StatRow>
          {reading.control.money === null && (
            <p className="text-xs text-muted-foreground">
              These apply from the next start.
            </p>
          )}
          <div className="grid gap-2">
            <h3 className="eyebrow text-muted-foreground">
              The next trade with these settings
            </h3>
            <NextTrades
              trades={nextTrades(
                money,
                limits,
                worth ?? DEFAULT_MONEY.bankroll,
                rule,
                reading.status?.edge?.share
              )}
              rule={rule}
              first={worth === null ? "An account of" : "The account now"}
            />
          </div>
        </div>
      ) : (
        <OldBot problem={OLD_BOT} commit={reading.commit} />
      )}
    </Panel>
  )
}

/**
 * How much of the edge that the strategy expected its own trades brought in, and
 * what that does to the stakes. Nothing where the size in the rule trades.
 */
export function MeasuredEdge({ reading }: { reading: BotReading }) {
  const words = edgeWords(reading)
  if (words === null) return null
  return (
    <Panel
      title="Measured edge"
      explain={
        <>
          <p>
            What the strategy&apos;s own trades made, held against what it
            expected of them.
          </p>
          {words.about !== null && <p>{words.about}</p>}
        </>
      }
    >
      <div className="grid gap-4 rounded-xl border bg-card p-5 md:p-7">
        {words.figures.length > 0 && (
          <StatRow>
            {words.figures.map(({ label, value, note, amount }) => (
              <StatTile
                key={label}
                label={label}
                value={value}
                note={note}
                direction={
                  amount === undefined ? undefined : directionOf(amount)
                }
              />
            ))}
          </StatRow>
        )}
        <p className="max-w-[62ch] text-ui text-muted-foreground">
          {words.line}
        </p>
      </div>
    </Panel>
  )
}

export function Limits({
  reading,
  now,
  onCommand,
}: {
  reading: BotReading
  now: number
  onCommand: SendCommand
}) {
  const { status, control } = reading
  // An older bot has ceilings of its own.
  const isAlone =
    knowsOpenEnds(status) ||
    ((status?.mode ?? control.mode) === "paper" && knowsMoney(status))
  const isFixed = paperRunOf(reading) !== null
  return (
    <Panel
      title="Limits"
      fact={isFixed && "Fixed for the paper run"}
      explain={
        isAlone
          ? "What the bot goes by: your limits and no others."
          : "What the bot goes by: the stricter of yours and its own ceilings."
      }
      action={
        // Where the trading settings count, the limits are part of them.
        isFixed || (usesMoney(control) && knowsMoney(status)) ? undefined : (
          <ChangeLimits reading={reading} now={now} onCommand={onCommand} />
        )
      }
    >
      <dl className={ROWS}>
        {LIMIT_FIELDS.map((field) => {
          const { value, note } = limitLine(reading, field)
          return (
            <div
              key={field.key}
              className="flex items-baseline justify-between gap-4 py-2.5"
            >
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="text-right">
                <span className="figure font-medium">{value}</span>
                {note !== null && (
                  <span className="block text-xs text-muted-foreground tabular-nums">
                    {note}
                  </span>
                )}
              </dd>
            </div>
          )
        })}
      </dl>
    </Panel>
  )
}

/** What this bot trades: one strategy version, or several side by side, each on its coin with its share of the stake. */
export function Strategy({
  reading,
  gone,
  scores,
  onCommand,
}: {
  reading: BotReading
  /** `Trading.gone`. Empty until that was read. */
  gone: readonly string[]
  /** Null until they have been read. */
  scores: ScoreBook | null
  onCommand: SendCommand
}) {
  const { control, controlProblem, status, checksum, planProblem } = reading
  const { plan } = control
  const { name, note, isChosen, running: other } = strategyNow(reading)
  const still = other !== null && (
    <p className="text-ui font-medium text-warn">
      The run under way still trades another one: {other}. The bot changes over
      at its next look.
    </p>
  )
  const about = (
    <div className="grid gap-1 rounded-xl border bg-card p-4">
      <p className="font-medium">{name}</p>
      {note !== null && <p className="text-ui text-muted-foreground">{note}</p>}
      {!isChosen && (
        <p className="text-ui text-muted-foreground">
          {reading.lost?.includes("plan")
            ? "This is the standard strategy. The one that you chose is lost, so assign it again."
            : "Nothing is assigned yet, so the first start takes this one."}
        </p>
      )}
      {still}
    </div>
  )
  const all = <MoreLink href="/strategies">All strategies</MoreLink>
  // A bot from before would take several strategies for damaged commands, and commands that cannot be read are not changed from here.
  const canChange =
    knowsSets(status) &&
    (controlProblem === null || controlProblem === "missing")
  const action = canChange ? (
    <ChangeStrategies
      plan={plan}
      gone={gone}
      lines={planEditLines(reading)}
      scores={scores}
      onCommand={onCommand}
    />
  ) : (
    all
  )
  // The heading row has room for one control. The link moves below when the button is there.
  const more = canChange && <div className="flex justify-end">{all}</div>
  if (!plan)
    return (
      <Panel title="Strategy" action={action}>
        <div className="grid gap-3">
          {about}
          {more}
        </div>
      </Panel>
    )
  if (plan.kind === "set")
    return (
      <Panel title="Strategies" action={action}>
        <div className="grid gap-3">
          {planProblem !== null && <Problems problems={[planProblem]} />}
          {still}
          <PlanLegs legs={plan.legs} running={status?.legs} />
          <PlanIndexes legs={plan.legs} indexes={status?.indexes} />
          {more}
        </div>
      </Panel>
    )
  const running = status?.rule ?? null
  return (
    <Panel title="Strategy" action={action}>
      <div className="grid gap-3">
        {planProblem !== null && <Problems problems={[planProblem]} />}
        {about}
        <RuleSummary rule={plan.rule} />
        {moneyOf(control) !== null && knowsMoney(status) && (
          <p className="text-ui text-muted-foreground">
            Size: by your trading settings, not by this rule.
          </p>
        )}
        <dl className={ROWS}>
          <div className="grid gap-1 py-2.5">
            <dt className="flex items-center gap-1 text-muted-foreground">
              Checksum
              <Explain about="the checksum">
                It names exactly what the rule decides. A rule with another
                checksum is another rule.
              </Explain>
            </dt>
            <dd className="font-mono text-xs break-all">{checksum}</dd>
          </div>
          <div className="flex items-baseline justify-between gap-4 py-2.5">
            <dt className="text-muted-foreground">Counts as proof</dt>
            <dd className="font-medium">
              {plan.counted ? "Yes, the rule is frozen" : "No"}
            </dd>
          </div>
          {running !== null && running.checksum !== checksum && (
            <div className="grid gap-1 py-2.5">
              <dt className="text-muted-foreground">
                The run under way trades another rule
              </dt>
              <dd className="font-mono text-xs break-all">
                {running.checksum}
              </dd>
            </div>
          )}
        </dl>
        {more}
      </div>
    </Panel>
  )
}
