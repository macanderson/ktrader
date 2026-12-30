"use client"

import type { Comparison } from "@ktrader/core/strategy/compare"
import { bodyHash } from "@ktrader/core/strategy/catalog"
import { factsOf } from "@ktrader/kalshi/contract-kinds"
import { buttonVariants } from "@ktrader/ui/components/button"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@ktrader/ui/components/collapsible"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { EdgeGauge, GAUGE_LEGEND, gaugeRange } from "@ktrader/ui/kit/edge-gauge"
import { EdgeVerdict } from "@ktrader/ui/kit/edge-verdict"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { Panel } from "@ktrader/ui/kit/panel"
import { signedCents } from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { ChevronDownIcon } from "lucide-react"
import Link from "next/link"

import type { PartNow } from "@/app/bot/live"
import { botWords, partWords } from "@/app/bot/live-words"
import type { BotSide } from "@/app/bot/side"
import { legName } from "@/app/bot/plan-words"
import { byClass, contractPath } from "@/app/trading/contracts"
import { togetherWords } from "@/app/trading/words"
import type { ClassEdge, TradedLine } from "@/app/trading/model"
import { MoreLink } from "@/components/more-link"
import { kindOf } from "@/lib/records"

import type { BotData } from "./data"
import { Decisions, type SaveOwnPrice } from "./decisions"
import { SideMark, useLive } from "./live-view"

/** One strategy on one contract type, with what the trades there say about its test. */
interface Row {
  now: PartNow
  /** Null until it has been read, and where it could not be read. */
  line: TradedLine | null
}

const partKey = (series: string, hash: string): string => `${series} ${hash}`

/**
 * Everything the bot trades, asset class by asset class: what each strategy does right now
 * and whether its trades there are better or worse than its test. A row opens to every
 * decision of the contract that trades now.
 */
export function Traded({
  side,
  trading,
  now,
  commit,
  onOwnPrice,
}: {
  side: BotSide
  /** Null until it has been read. */
  trading: BotData["trading"]
  now: number
  commit: string | null
  onOwnPrice: SaveOwnPrice
}) {
  const { view, opened, open } = useLive()
  const lines = new Map(
    trading?.contracts
      .flatMap((contract) => contract.lines)
      .filter((line) => line.side === side && line.duty !== "past")
      .map((line) => [partKey(line.facts.series, line.hash), line])
  )
  const rows = view.parts.map((one): Row => ({
    now: one,
    line: lines.get(partKey(one.part.series, bodyHash(one.part.rule))) ?? null,
  }))
  // One scale for all of them, so that the dots can be compared.
  const range = gaugeRange(
    rows.flatMap(({ line }) => [line?.live ?? null, line?.test?.stats ?? null])
  )
  return (
    <Panel
      title="What it trades"
      description="What one contract made on average after fees, the bot against its test"
      action={<MoreLink href="/strategies">Strategies</MoreLink>}
    >
      {/* What the bot decides is read out. The prices would never stop. */}
      <p aria-live="polite" className="sr-only">
        {view.calls.length > 0 && botWords(view)}
      </p>
      {rows.length === 0 ? (
        <EmptyState
          title="No strategy is assigned"
          description="Pick one on the Strategies page. The bot trades it from its next start on."
          action={
            <Link href="/strategies" className={buttonVariants()}>
              Pick a strategy
            </Link>
          }
        />
      ) : (
        <div className="grid gap-7">
          {byClass(rows, ({ now: { part } }) => factsOf(part.series)).map(
            ({ of, members }) => (
              <section key={of.id} aria-label={of.name}>
                <ClassHead
                  name={of.name}
                  edge={
                    trading?.classes.find(
                      (one) => one.side === side && one.of.id === of.id
                    ) ?? null
                  }
                  isReading={trading === null}
                />
                <ul className="divide-y border-y">
                  {members.map((row) => (
                    <TradedRow
                      key={row.now.part.key}
                      row={row}
                      range={range}
                      isReading={trading === null}
                      isOpen={row.now.part.key === opened}
                      onOpen={(isOpen) =>
                        open(isOpen ? row.now.part.key : null)
                      }
                    >
                      <Decisions
                        now={now}
                        commit={commit}
                        onOwnPrice={onOwnPrice}
                      />
                    </TradedRow>
                  ))}
                </ul>
              </section>
            )
          )}
          <Legend />
        </div>
      )}
    </Panel>
  )
}

/** An asset class with one verdict for all that the bot trades in it. */
const ClassHead = ({
  name,
  edge,
  isReading,
}: {
  name: string
  edge: ClassEdge | null
  isReading: boolean
}) => (
  <header className="grid gap-1 pb-2.5">
    <div className="flex items-center justify-between gap-x-4">
      <h3 className="text-lg font-semibold">{name}</h3>
      <Verdict kind={edge?.comparison.kind} isReading={isReading} />
    </div>
    {/* Two lines of a phone are kept free, so that the rows stay where they are when it comes. */}
    <p className="min-h-10 max-w-[110ch] text-ui text-soft md:min-h-5">
      {edge
        ? togetherWords(edge)
        : !isReading &&
          "How its trades compare with their tests is not known right now."}
    </p>
  </header>
)

/** One verdict. It is as high while it is being read, so that nothing below it moves under a finger. */
const Verdict = ({
  kind,
  words,
  isReading,
}: {
  kind: Comparison["kind"] | undefined
  words?: "short" | "whole"
  isReading: boolean
}) =>
  isReading ? (
    <Skeleton
      className={cn("h-5 rounded-full", words === "short" ? "w-16" : "w-32")}
    />
  ) : kind ? (
    <EdgeVerdict kind={kind} words={words} />
  ) : (
    <span className="h-5 text-ui text-muted-foreground">Not known</span>
  )

function TradedRow({
  row: { now, line },
  range,
  isReading,
  isOpen,
  onOpen,
  children,
}: {
  row: Row
  range: readonly [number, number]
  isReading: boolean
  isOpen: boolean
  onOpen: (isOpen: boolean) => void
  children: React.ReactNode
}) {
  const facts = factsOf(now.part.series)
  return (
    <li>
      <Collapsible open={isOpen} onOpenChange={onOpen}>
        {/* The row takes the press, not what is in it: a browser drops one that began on a placeholder which is gone when the finger lifts. */}
        <CollapsibleTrigger className="group grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 py-3 text-left *:pointer-events-none hover:bg-muted/40 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_minmax(0,1.2fr)_7.5rem]">
          <span className="min-w-0">
            <span className="block font-semibold">
              {facts.asset.name}{" "}
              <span className="text-ui font-normal whitespace-nowrap text-muted-foreground">
                {facts.kind.name}
              </span>
            </span>
            <span className="block text-ui text-pretty text-soft">
              {line?.title ?? legName(now.part.rule)}
            </span>
          </span>
          <span className="flex items-center gap-2 self-start lg:order-last lg:self-center lg:justify-self-end">
            <Verdict
              kind={line?.comparison.kind}
              words="short"
              isReading={isReading}
            />
            <ChevronDownIcon
              aria-hidden="true"
              className="size-4 text-muted-foreground transition-transform group-data-panel-open:rotate-180"
            />
          </span>
          <span className="col-span-full lg:order-2 lg:col-span-1">
            <Averages line={line} range={range} isReading={isReading} />
          </span>
          <span className="col-span-full text-ui lg:order-1 lg:col-span-1">
            <Doing now={now} />
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="mb-4 grid gap-5 rounded-xl border bg-card p-4 md:p-6">
            {children}
            <div className="flex justify-end border-t pt-4">
              <MoreLink href={contractPath(facts)}>Open this market</MoreLink>
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  )
}

/** What the strategy did on the contract that trades now. */
function Doing({ now }: { now: PartNow }) {
  const { bought } = now
  const side = bought?.side ?? null
  return (
    <span className="flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
      <span className="text-muted-foreground lg:sr-only">Now</span>
      {bought !== null && side !== null && (
        <SideMark kind={kindOf(bought.ticker)} side={side} />
      )}
      <span className={cn(side === null && "text-soft")}>{partWords(now)}</span>
    </span>
  )
}

function Averages({
  line,
  range,
  isReading,
}: {
  line: TradedLine | null
  range: readonly [number, number]
  isReading: boolean
}) {
  if (isReading) return <Skeleton className="block h-10 w-full" />
  const live = line?.live ?? null
  const test = line?.test?.stats ?? null
  return (
    <span className="grid gap-1">
      <EdgeGauge live={live} test={test} range={range} />
      <span className="flex justify-between gap-4 text-ui tabular-nums">
        <Average
          label="Bot"
          of={live}
          none={line === null ? "not known" : "no trades yet"}
        />
        <Average
          label="Test"
          of={test}
          none={line === null ? "not known" : "none yet"}
        />
      </span>
    </span>
  )
}

const Average = ({
  label,
  of,
  none,
}: {
  label: string
  of: { net: number; trades: number } | null
  none: string
}) => (
  <span className="whitespace-nowrap">
    <span className="text-muted-foreground">{label} </span>
    {of === null || of.trades === 0 ? (
      <span className="text-muted-foreground">{none}</span>
    ) : (
      <>
        <span
          className={cn("font-semibold", DIRECTION_TEXT[directionOf(of.net)])}
        >
          {signedCents(of.net)}
        </span>{" "}
        <span className="text-xs text-muted-foreground">
          {of.trades.toLocaleString("en-US")}{" "}
          {of.trades === 1 ? "trade" : "trades"}
        </span>
      </>
    )}
  </span>
)

const Legend = () => (
  <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs text-muted-foreground">
    {GAUGE_LEGEND.map(({ label, mark }) => (
      <li key={label} className="flex items-center gap-2">
        <span aria-hidden="true">{mark}</span>
        {label}
      </li>
    ))}
    <li className="flex items-center gap-2">
      <span
        aria-hidden="true"
        className="inline-block h-3.5 border-l border-dashed border-faint"
      />
      Neither won nor lost
    </li>
  </ul>
)

/** For the card at the top: each asset class that the bot trades with its verdict, nothing else. */
export function ClassVerdicts({
  side,
  trading,
}: {
  side: BotSide
  trading: BotData["trading"]
}) {
  // From the bot's settings, which are there before the verdicts are: the card keeps its height.
  const classes = byClass(useLive().view.parts, ({ part }) =>
    factsOf(part.series)
  )
  if (classes.length === 0) return null
  return (
    <dl className="grid gap-x-6 gap-y-2 border-t pt-3.5 text-ui sm:flex sm:flex-wrap">
      {classes.map(({ of }) => (
        <div
          key={of.id}
          className="flex items-center justify-between gap-2 sm:justify-start"
        >
          <dt className="text-muted-foreground">{of.name}</dt>
          <dd>
            <Verdict
              kind={
                trading?.classes.find(
                  (one) => one.side === side && one.of.id === of.id
                )?.comparison.kind
              }
              isReading={trading === null}
            />
          </dd>
        </div>
      ))}
    </dl>
  )
}
