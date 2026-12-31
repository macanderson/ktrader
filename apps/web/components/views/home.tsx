"use client"

import type { Return, ReturnSpan } from "@ktrader/core/records/returns"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { DIRECTION_TEXT, directionOf } from "@ktrader/ui/kit/direction"
import { EdgeVerdict } from "@ktrader/ui/kit/edge-verdict"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { EquityChart } from "@ktrader/ui/kit/equity-chart"
import { FeedDot } from "@ktrader/ui/kit/feed-badge"
import { Panel } from "@ktrader/ui/kit/panel"
import {
  dollars,
  percent,
  signedDollars,
  timeOfDay,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { ChevronRightIcon } from "lucide-react"
import Link from "next/link"

import { type BotSide, SIDES, sidePath } from "@/app/bot/side"
import { byClass, contractPath } from "@/app/trading/contracts"
import {
  activeContracts,
  type BotTrading,
  type ContractSide,
  type ContractTrading,
  type Trading,
} from "@/app/trading/model"
import { Problems } from "@/components/held-back"
import { MoreLink } from "@/components/more-link"
import { useFresh } from "@/lib/fresh"

/**
 * The dashboard: what both accounts are worth and made, and every market that the bots
 * trade. Both tables have the same three columns, so real money and paper stand under
 * their own heading all the way down the page.
 */
const NAMES = "w-[36%] pr-3 text-left"
const FIGURES = "w-[32%] pl-3 text-right"

export function HomeView({ first }: { first: Trading }) {
  const { value, problem } = useFresh("/api/trading", first)
  const { bots, contracts, problems } = value
  return (
    <div className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] lg:grid-rows-[auto_1fr]">
      <h1 className="sr-only">Home</h1>
      {(problems.length > 0 || problem !== null) && (
        <div className="lg:col-span-2">
          <Problems
            problems={problem === null ? problems : [problem, ...problems]}
          />
        </div>
      )}
      <Accounts bots={bots} />
      <div className="lg:col-start-2 lg:row-span-2">
        <BeingTraded contracts={activeContracts(contracts)} bots={bots} />
      </div>
      <Profits bots={bots} />
    </div>
  )
}

const ROWS: readonly { span: ReturnSpan; label: string }[] = [
  { span: "today", label: "Today" },
  { span: "week", label: "7 days" },
  { span: "month", label: "30 days" },
  { span: "all", label: "All time" },
]

/** Both accounts side by side: what they are worth, and what the trades brought. */
function Accounts({ bots }: { bots: Trading["bots"] }) {
  return (
    <section aria-label="Returns">
      <table className="w-full table-fixed">
        <caption className="sr-only">
          What each bot made, after fees, and what that is for each dollar that
          its contracts cost
        </caption>
        <thead>
          <tr className="align-top">
            <td className={NAMES} />
            {SIDES.map(({ value: side, label }) => (
              <th key={side} scope="col" className={cn(FIGURES, "font-normal")}>
                <BotLink side={side} label={label} bot={bots[side]} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.map(({ span, label }) => (
            <tr key={span} className="border-t [&>*]:py-1.5">
              <th
                scope="row"
                className={cn(
                  NAMES,
                  "text-ui font-normal text-muted-foreground"
                )}
              >
                {label}
              </th>
              {SIDES.map(({ value: side }) => (
                <td key={side} className={FIGURES}>
                  <Made of={bots[side].returns[span]} />
                </td>
              ))}
            </tr>
          ))}
          <tr className="border-t [&>*]:py-2.5">
            <th
              scope="row"
              className={cn(NAMES, "text-ui font-normal text-muted-foreground")}
            >
              Open trades
            </th>
            {SIDES.map(({ value: side }) => (
              <td key={side} className={cn(FIGURES, "figure")}>
                {bots[side].open}
              </td>
            ))}
          </tr>
        </tbody>
      </table>
    </section>
  )
}

/** The head of a column leads to its bot. It says what the account is worth and what the bot does. */
const BotLink = ({
  side,
  label,
  bot,
}: {
  side: BotSide
  label: string
  bot: BotTrading
}) => (
  <Link
    href={sidePath(side)}
    className="group -mr-1 inline-flex flex-col items-end touch-target"
  >
    <span className="flex items-center text-base font-semibold group-hover:underline">
      {label}
      <ChevronRightIcon
        aria-hidden="true"
        className="size-4 text-muted-foreground"
      />
    </span>
    <span className="mr-1 mb-1.5 flex items-center gap-1.5 text-xs text-muted-foreground">
      <FeedDot state={bot.dot} />
      {bot.word}
    </span>
    <span className="mr-1">
      <Worth bot={bot} />
    </span>
  </Link>
)

function Worth({ bot: { account } }: { bot: BotTrading }) {
  const { total, ts, isOld } = account
  if (total === null)
    return (
      <span className="text-xl display text-faint">
        <span aria-hidden="true">–</span>
        <span className="sr-only">not known yet</span>
      </span>
    )
  return (
    <>
      <span
        className={cn(
          "block text-xl display",
          isOld && "text-muted-foreground"
        )}
      >
        {dollars(total)}
      </span>
      {isOld && ts !== null && (
        <span className="block text-2xs text-muted-foreground">
          at {timeOfDay(ts)}
        </span>
      )}
    </>
  )
}

/** Dollars, and below them the share of what the contracts cost. */
function Made({ of: { trades, pnl, share } }: { of: Return }) {
  if (trades === 0)
    return (
      <span className="block py-2 text-ui text-muted-foreground">
        No trades
      </span>
    )
  return (
    <>
      <span
        className={cn(
          "block text-base leading-5 font-semibold tabular-nums",
          DIRECTION_TEXT[directionOf(pnl)]
        )}
      >
        {signedDollars(pnl)}
      </span>
      {share !== null && (
        <span className="block text-xs text-muted-foreground tabular-nums">
          {share > 0 && "+"}
          {percent(share, 1)}
        </span>
      )}
    </>
  )
}

/** Every contract type that a bot is on, by asset class, with what each bot made there. */
function BeingTraded({
  contracts,
  bots,
}: {
  contracts: readonly ContractTrading[]
  bots: Trading["bots"]
}) {
  return (
    <Panel
      title="Markets being traded"
      action={<MoreLink href="/markets">All markets</MoreLink>}
    >
      {contracts.length === 0 ? (
        <EmptyState
          title="No market is being traded"
          description="Give a bot a strategy, and every market that it trades shows up here with what it makes there."
        />
      ) : (
        <div className="@container/table">
          <table className="w-full table-fixed">
            <caption className="sr-only">
              What each bot made in each market so far, and whether that is what
              the tests of its strategies promised
            </caption>
            <thead className="max-lg:sr-only">
              <tr className="border-b border-border-strong [&>*]:pb-2 [&>*]:eyebrow [&>*]:text-muted-foreground">
                <th scope="col" className={NAMES}>
                  Market
                </th>
                {SIDES.map(({ value, label }) => (
                  <th key={value} scope="col" className={FIGURES}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            {byClass(contracts, ({ facts }) => facts).map(({ of, members }) => (
              <tbody key={of.id} className="group/class">
                <tr>
                  <th
                    scope="rowgroup"
                    colSpan={3}
                    className="pt-1 pb-1 text-left eyebrow text-muted-foreground lg:pt-4"
                  >
                    {of.name}
                  </th>
                </tr>
                {members.map((contract) => (
                  <Market
                    key={contract.facts.series}
                    contract={contract}
                    bots={bots}
                  />
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
    </Panel>
  )
}

function Market({
  contract: { facts, sides },
  bots,
}: {
  contract: ContractTrading
  bots: Trading["bots"]
}) {
  return (
    <tr className="relative border-t hover:bg-muted/50 [&>*]:py-2.5 [&>*]:align-top">
      <th scope="row" className={cn(NAMES, "font-normal")}>
        {/* The whole row leads there. */}
        <Link
          href={contractPath(facts)}
          className="after:absolute after:inset-0"
        >
          <span className="block font-semibold">{facts.asset.name}</span>
          <span className="block text-xs text-pretty text-muted-foreground">
            {facts.kind.name}
          </span>
        </Link>
      </th>
      {SIDES.map(({ value: side }) => (
        <td key={side} className={FIGURES}>
          <There at={sides[side]} isTrading={bots[side].isTrading} />
        </td>
      ))}
    </tr>
  )
}

/** One bot in one market. The verdict is only for what it trades there right now. */
function There({
  at: { duty, returns, verdict },
  isTrading,
}: {
  at: ContractSide
  /** Whether the bot trades at all. */
  isTrading: boolean
}) {
  if (duty === null)
    return (
      <span className="text-faint">
        <span aria-hidden="true">–</span>
        <span className="sr-only">not traded</span>
      </span>
    )
  const { trades, pnl } = returns.all
  return (
    <span className="grid justify-items-end gap-1">
      <span
        className={cn(
          "font-semibold tabular-nums",
          DIRECTION_TEXT[directionOf(pnl)]
        )}
      >
        {trades === 0 ? "$0.00" : signedDollars(pnl)}
      </span>
      {duty === "running" && verdict !== null ? (
        <EdgeVerdict kind={verdict} words="short" />
      ) : (
        <span className="text-xs text-muted-foreground">
          {duty === "past"
            ? "Stopped"
            : isTrading
              ? "Next start"
              : "Bot is off"}
        </span>
      )}
    </span>
  )
}

/** The profit of each bot day by day. Two charts with a scale each: the two accounts are not of one size. */
function Profits({ bots }: { bots: Trading["bots"] }) {
  const traded = SIDES.filter(({ value }) => bots[value].profit.length > 0)
  if (traded.length === 0) return null
  return (
    <Panel title="Profit so far" className="lg:col-start-1">
      <div className="grid gap-8 sm:grid-cols-2 lg:grid-cols-1">
        {traded.map(({ value: side, label }) => (
          <div key={side} className="min-w-0">
            <h3 className="mb-1 text-ui text-muted-foreground">{label}</h3>
            <EquityChart
              points={bots[side].profit}
              label={`${label}, profit after fees`}
            />
          </div>
        ))}
      </div>
    </Panel>
  )
}

export const HomeSkeleton = () => (
  <div
    role="status"
    aria-label="Loading your bots"
    className="grid gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,26rem)_minmax(0,1fr)]"
  >
    <Skeleton className="h-80 rounded-xl" />
    <Skeleton className="h-96 rounded-xl" />
  </div>
)
