"use client"

import type { BotStatusDetails, Desk } from "@ktrader/core"
import { contractsText } from "@ktrader/core/orders"
import type { Decision } from "@ktrader/core/records/decisions"
import type { OwnTrade } from "@ktrader/core/records/own-trades"
import { betterSide } from "@ktrader/core/sim/turn-reading"
import type { TurnReading } from "@ktrader/core/sim/turn-reading"
import { priceFromCents, priceToCents } from "@ktrader/core/units"
import { coinOfTicker } from "@ktrader/kalshi/coins"
import { contractUrl } from "@ktrader/kalshi/links"
import { Button } from "@ktrader/ui/components/button"
import {
  DIRECTION_TEXT,
  type Direction,
  DirectionMark,
  directionOf,
  HeavyArrow,
} from "@ktrader/ui/kit/direction"
import { EmptyState } from "@ktrader/ui/kit/empty-state"
import { NumberField, SwitchField } from "@ktrader/ui/kit/field"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatRow, StatTile } from "@ktrader/ui/kit/stat-tile"
import { ContractButton } from "@ktrader/ui/kit/trade-button"
import {
  bitcoin,
  cents,
  countdown,
  odds,
  signedCents,
  timeOfDay,
  timeRange,
} from "@ktrader/ui/lib/format"
import { cn } from "@ktrader/ui/lib/utils"
import { callWord } from "@ktrader/ui/lib/words"
import * as React from "react"

import type {
  BotHistory,
  BotReading,
  OwnPrice,
  TradeRecord,
} from "@/app/bot/api"
import {
  type Cell,
  type Holding,
  livePartsOf,
  NO_PART,
  type LiveView,
  liveView,
  type PartNow,
  type Waiting,
} from "@/app/bot/live"
import {
  botWords,
  cellWord,
  comparedWords,
  goalWords,
  liveWords,
  nextWords,
  partWords,
} from "@/app/bot/live-words"
import { legName } from "@/app/bot/plan-words"
import { paidDollars, signedPaidDollars } from "@/app/bot/small-money"
import type { Sent } from "@/app/bot/store"
import { updateCommand } from "@/app/bot/words"
import { marketName, nameInSentence } from "@/app/strategies/markets"
import { DataTable } from "@/components/data-table"
import { useClock } from "@/components/live-provider"
import { SpeedPanel } from "@/components/views/bot-speed"
import { TurnsPanel } from "@/components/views/bot-turns"
import { BotStrategy } from "@/components/strategy-results/bot-strategy"
import {
  useCall,
  useDesk,
  useNotificationAccess,
  useSettings,
} from "@/lib/live"
import { tickerName } from "@/lib/records"

/** Writes down what the owner paid, and says how it went. Never rejects. */
export type SaveOwnPrice = (price: OwnPrice) => Promise<Sent>

type Side = Decision["side"] & string

const directionFor = (side: Side): "up" | "down" =>
  side === "yes" ? "up" : "down"

/** "▲ UP" in its colour, so that a side is never a colour alone. */
function SideMark({
  kind = "updown",
  side,
  className,
}: {
  kind?: Holding["kind"]
  side: Side
  className?: string
}) {
  const direction = directionFor(side)
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1 font-medium whitespace-nowrap",
        DIRECTION_TEXT[direction],
        className
      )}
    >
      <DirectionMark direction={direction} className="size-2" />
      {callWord(kind, side)}
    </span>
  )
}

interface Live {
  view: LiveView
  /** Shows another strategy of the bot, by the key of its part. */
  show: (key: string) => void
}

const LiveContext = React.createContext<Live | null>(null)

const currentOf = (desk: Desk) => desk.current

/**
 * Follows the rule of the strategy that is shown on this browser's own prices, and
 * joins that with what the bot has said. Only what reads it is drawn again when a
 * price moves.
 */
export function LiveViewProvider({
  reading,
  history,
  now,
  children,
}: {
  reading: BotReading
  history: BotHistory | null
  now: number
  children: React.ReactNode
}) {
  const [shown, show] = React.useState<string | null>(null)
  const parts = livePartsOf(reading)
  const part = parts.find(({ key }) => key === shown) ?? parts[0] ?? NO_PART
  const call = useCall(part.rule)
  const current = useDesk(currentOf)
  const clock = useClock()
  const view = liveView({ reading, history, part, current, call, now, clock })
  return <LiveContext value={{ view, show }}>{children}</LiveContext>
}

function useLive(): Live {
  const live = React.use(LiveContext)
  if (live === null) throw new Error("There is no live view around this.")
  return live
}

export const useLiveView = (): LiveView => useLive().view

/* At the top of every tab */

/** The contract in five numbers. */
export function ContractTiles({ now }: { now: number }) {
  const { window, parts, calls, call, nextTs, holdings, waiting } =
    useLiveView()
  const [held] = holdings
  // The newest buy of all strategies. The card below tells of the one that is shown.
  const [bought] = calls
  const side = bought?.side ?? null
  const coin = parts.length > 1 && bought ? coinOfTicker(bought.ticker) : null
  return (
    <StatRow>
      <StatTile
        label="Time left"
        value={window && countdown(window.closeTs - now)}
        note={
          window
            ? `Contract ${timeRange(window.openTs, window.closeTs)}`
            : "Kalshi is closed for maintenance"
        }
      />
      <StatTile
        label="Bot's call"
        value={side === null ? "None" : callWord("updown", side)}
        direction={side === null ? undefined : directionFor(side)}
        note={
          bought
            ? `${coin === null ? "Called" : `${coin.name}, called`} at ${timeOfDay(bought.turn)}${calls.length > 1 ? `, and ${calls.length - 1} more` : ""}`
            : nextTs !== null
              ? `Decides next at ${timeOfDay(nextTs)}`
              : call.kind === "none" && call.isOver
                ? "Decides no more on this contract"
                : "Not deciding"
        }
      />
      <StatTile
        label="Holding"
        value={
          held
            ? `${contractsText(held.worth.qty)} ${callWord(held.kind, held.worth.side)}`
            : "Nothing"
        }
        direction={held && directionFor(held.worth.side)}
        note={
          held
            ? `Paid ${cents(held.worth.entry)} each${holdings.length > 1 ? `, and ${holdings.length - 1} more` : ""}`
            : null
        }
      />
      <StatTile
        label="If sold now"
        value={
          held && held.worth.ifSold !== null
            ? signedPaidDollars(held.worth.ifSold)
            : null
        }
        direction={
          held && held.worth.ifSold !== null
            ? directionOf(held.worth.ifSold)
            : undefined
        }
        note={
          held && held.worth.exit !== null
            ? `Sells at ${cents(held.worth.exit)}`
            : held
              ? "No price right now"
              : null
        }
      />
      <StatTile
        label="Waiting orders"
        value={String(waiting.length)}
        note={waiting.length > 0 ? "In the book now" : null}
      />
    </StatRow>
  )
}

/* The live tab */

const CARD = "rounded-xl border bg-card"

export function LiveTab({
  now,
  hasReport,
  counts,
  speed,
  clockGapMs,
  commit,
  record,
  failed,
  clearOrders,
  onOwnPrice,
  onHistory,
}: {
  now: number
  /** Whether a bot has said what it holds. */
  hasReport: boolean
  /** How often it looked and what came of it. An older bot does not say. */
  counts: BotStatusDetails["counts"]
  /** How late its numbers were. An older bot does not say. */
  speed: BotStatusDetails["speed"]
  /** How far its computer's clock is off. Undefined while it is right. */
  clockGapMs: BotStatusDetails["clockGapMs"]
  /** The version that runs on the web, for the command that updates an older bot. */
  commit: string | null
  /** Null until it has been read. */
  record: TradeRecord | null
  /** Why it could not be read. */
  failed: string | null
  /** What can be done about orders that nobody can find. */
  clearOrders: React.ReactNode
  onOwnPrice: SaveOwnPrice
  onHistory: () => void
}) {
  return (
    <div className="grid gap-10">
      <PartsPanel />
      <BotStrategy />
      <div className="grid items-start gap-x-10 gap-y-10 xl:grid-cols-[minmax(0,1fr)_minmax(0,28rem)]">
        <BotCall now={now} onOwnPrice={onOwnPrice} />
        {hasReport && (
          <div className="grid min-w-0 gap-10">
            <HoldingPanel />
            <WaitingPanel>{clearOrders}</WaitingPanel>
          </div>
        )}
      </div>
      <Minutes commit={commit} />
      {hasReport && <TurnsPanel counts={counts} />}
      {hasReport && <SpeedPanel speed={speed} clockGapMs={clockGapMs} />}
      <LastResults record={record} failed={failed} onHistory={onHistory} />
    </div>
  )
}

/**
 * What each strategy of a bot that trades several did on its contract. The one that
 * is pressed is the one that the rest of the tab is about.
 */
function PartsPanel() {
  const { view, show } = useLive()
  if (view.parts.length < 2) return null
  return (
    <Panel
      title="Every strategy right now"
      description="What each one did on the contract that trades now. Press one to see its decisions below"
    >
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {view.parts.map((one) => (
          <li key={one.part.key} className="grid">
            <Button
              variant="outline"
              aria-pressed={one.part.key === view.part.key}
              onClick={() => show(one.part.key)}
              className="h-auto flex-col items-start gap-1 rounded-xl p-4 text-left whitespace-normal aria-pressed:border-foreground"
            >
              <span className="font-medium">
                {marketName(one.part.series, one.part.rule)}
              </span>
              <span className="font-normal text-soft">
                {legName(one.part.rule)}
              </span>
              <PartState now={one} />
            </Button>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function PartState({ now }: { now: PartNow }) {
  const side = now.bought?.side ?? null
  return (
    <span className="flex flex-wrap items-baseline gap-x-1.5 tabular-nums">
      {side !== null && <SideMark side={side} />}
      <span
        className={side === null ? "font-normal text-muted-foreground" : ""}
      >
        {partWords(now)}
      </span>
    </span>
  )
}

function BigWords({ view }: { view: LiveView }) {
  const { call } = view
  const big =
    "flex flex-wrap items-center gap-x-4 gap-y-1 text-[clamp(2rem,7cqi,3.25rem)] headline leading-none"
  if (call.kind === "none")
    return (
      <p className={big}>
        {call.isOver ? "No call on this contract" : "No call yet"}
      </p>
    )
  const direction = directionFor(call.side)
  const word = callWord("updown", call.side)
  return (
    <p className={cn(big, DIRECTION_TEXT[direction])}>
      <HeavyArrow direction={direction} className="h-[0.8em]" />
      <span>
        {call.kind === "buy" ? (
          <>
            Buy {word} at {cents(call.price)}
          </>
        ) : (
          <>
            {word} called at {timeOfDay(call.decision.turn)}
          </>
        )}
      </span>
    </p>
  )
}

/** The side that all numbers of the card are about: the one that is called, else the better one. */
const sideOfInterest = (
  { call }: LiveView,
  seen: TurnReading | null
): Side | null =>
  call.kind === "none" ? seen && (betterSide(seen)?.side ?? null) : call.side

function BotCall({
  now,
  onOwnPrice,
}: {
  now: number
  onOwnPrice: SaveOwnPrice
}) {
  const view = useLiveView()
  const { window, live, told, isOld, bought, own, target, decimals } = view
  const { part, parts, isOtherRule } = view
  // Without prices of its own the page shows what the bot saw at its last turn, and says when that was.
  const numbers = live ?? told
  const side = sideOfInterest(view, numbers)
  const seen = numbers?.sides.find((each) => each.side === side) ?? null
  const word = side === null ? null : callWord("updown", side)
  const costs =
    live === null && told !== null
      ? `cost at ${timeOfDay(told.turn)}`
      : "costs now"
  const explained = liveWords(view)
  const contract =
    window === null
      ? "No contract trades right now"
      : `${timeRange(window.openTs, window.closeTs)}${target === null ? "" : `, UP wins at ${bitcoin(target, decimals)} or above`}`
  return (
    <Panel
      title={
        parts.length > 1
          ? `Bot's call on ${nameInSentence(marketName(part.series, part.rule))}`
          : "Bot's call"
      }
      description={
        parts.length > 1 ? `${legName(part.rule)}. ${contract}` : contract
      }
    >
      <div className={cn(CARD, "@container/call grid gap-6 p-5 md:p-7")}>
        <div className="grid gap-3">
          <BigWords view={view} />
          {/* Only what the bot itself decided is read out. The prices would never stop. */}
          <p aria-live="polite" className="max-w-[62ch] font-medium">
            {botWords(view)}
          </p>
          {explained !== null && (
            <p className="max-w-[62ch] text-soft">{explained}</p>
          )}
          {isOtherRule && (
            <p className="max-w-[62ch] text-soft">
              The run under way trades another rule than the one chosen for the
              next start, so its decisions can differ from the live prices here.
            </p>
          )}
        </div>
        <div className="grid gap-6">
          <StatRow className="border-t pt-6">
            <StatTile
              label={
                word === null
                  ? `${costs[0]?.toUpperCase()}${costs.slice(1)}`
                  : `${word} ${costs}`
              }
              value={seen?.price == null ? null : cents(seen.price)}
              note={live && isOld ? "An old price" : null}
            />
            <StatTile
              label="Buy up to"
              value={numbers?.highest == null ? null : cents(numbers.highest)}
              note="The most the rule pays"
            />
            <StatTile
              label={word === null ? "Odds" : `Odds of ${word}`}
              value={seen?.odds == null ? null : odds(seen.odds)}
            />
            <StatTile
              label="Edge after fee"
              value={seen?.edge == null ? null : signedCents(seen.edge)}
              direction={
                seen?.edge == null ? undefined : directionOf(seen.edge)
              }
              note={
                numbers?.needed == null
                  ? null
                  : `The rule needs ${cents(numbers.needed)}`
              }
            />
          </StatRow>
          {numbers !== null && numbers.sides.length > 0 && (
            <BothSides
              sides={numbers.sides}
              caption={
                live === null
                  ? `Both sides at ${timeOfDay(numbers.turn)}`
                  : "Both sides at this moment"
              }
            />
          )}
        </div>
        {bought !== null && bought.side !== null && (
          <OwnPriceForm
            key={`${bought.ticker} ${bought.side}`}
            decision={bought}
            side={bought.side}
            own={own}
            onSave={onOwnPrice}
          />
        )}
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-t pt-5">
          <p className="text-ui text-muted-foreground tabular-nums">
            {nextWords(view, now)}
          </p>
          {window !== null && (
            <ContractButton href={contractUrl({ ticker: window.ticker })}>
              Open the contract on Kalshi
            </ContractButton>
          )}
        </div>
        <BuyAlertSwitch />
      </div>
    </Panel>
  )
}

function BothSides({
  sides,
  caption,
}: Pick<TurnReading, "sides"> & { caption: string }) {
  return (
    <DataTable
      caption={caption}
      rows={sides}
      keyOf={({ side }) => side}
      columns={[
        { head: "Side", cell: ({ side }) => <SideMark side={side} /> },
        {
          head: "Odds",
          numeric: true,
          cell: (each) => (each.odds === null ? "–" : odds(each.odds)),
        },
        {
          head: "Costs",
          numeric: true,
          cell: ({ price }) => (price === null ? "–" : cents(price)),
        },
        {
          head: "Edge",
          numeric: true,
          cell: ({ edge }) => (edge === null ? "–" : signedCents(edge)),
        },
        {
          head: "Rule",
          numeric: true,
          cell: ({ meets }) => (meets ? "Cheap enough" : "Too dear"),
        },
      ]}
    />
  )
}

/** The one place where the owner says what they paid themselves. It is a note, not an order. */
function OwnPriceForm({
  decision,
  side,
  own,
  onSave,
}: {
  decision: Decision
  side: Side
  own: OwnTrade | null
  onSave: SaveOwnPrice
}) {
  const [typed, setTyped] = React.useState<number | null>(null)
  const [isSaving, setSaving] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  const word = callWord("updown", side)
  async function save(price: number | null): Promise<void> {
    setSaving(true)
    setProblem(null)
    const sent = await onSave({ ticker: decision.ticker, side, price })
    setSaving(false)
    if (sent.ok) setTyped(null)
    else setProblem(sent.text)
  }
  const compared =
    own &&
    decision.paid !== null &&
    comparedWords(own, { side, price: decision.paid })
  if (own !== null)
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-5 text-ui">
        <p className="font-medium">
          You paid {cents(own.price)} for {word}
          {compared ? `, ${compared}.` : "."}
        </p>
        <Button
          variant="outline"
          disabled={isSaving}
          onClick={() => void save(null)}
          className="touch-target"
        >
          Remove my price
        </Button>
        {problem !== null && (
          <p role="alert" className="font-medium text-destructive">
            {problem}
          </p>
        )}
      </div>
    )
  return (
    <form
      noValidate
      onSubmit={(event) => {
        event.preventDefault()
        if (typed === null) setProblem("Enter the price of one contract.")
        else void save(priceFromCents(typed))
      }}
      className="flex flex-wrap items-start gap-3 border-t pt-5"
    >
      <NumberField
        label={`Your own price for ${word}`}
        hint="If you bought by hand: what one contract cost you."
        error={problem}
        unit="¢"
        value={typed}
        placeholder={
          decision.limit === null
            ? undefined
            : String(priceToCents(decision.limit))
        }
        disabled={isSaving}
        onChange={setTyped}
        className="w-60"
      />
      <Button
        type="submit"
        variant="outline"
        disabled={isSaving}
        className="mt-6 touch-target"
      >
        {isSaving ? "Saving" : "Save my price"}
      </Button>
    </form>
  )
}

function BuyAlertSwitch() {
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
      className="border-t pt-5"
    />
  )
}

/* What is open */

function Row({
  label,
  children,
}: {
  label: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right figure font-medium">{children}</dd>
    </div>
  )
}

function Amount({ amount }: { amount: number }) {
  const direction: Direction = directionOf(amount)
  return (
    <span
      className={cn(
        "inline-flex items-baseline gap-1 whitespace-nowrap",
        DIRECTION_TEXT[direction]
      )}
    >
      <DirectionMark direction={direction} className="size-2" />
      {signedPaidDollars(amount)}
    </span>
  )
}

function HoldingCard({ holding }: { holding: Holding }) {
  const { ticker, kind, position, worth, closeTs, isOver } = holding
  const { side, qty, entry, exit, ifSold, ifWon, ifLost } = worth
  const direction = directionFor(side)
  const other = side === "yes" ? "no" : "yes"
  return (
    <li className={cn(CARD, "p-5")}>
      <p
        className={cn(
          "flex items-center gap-2 text-2xl headline leading-tight",
          DIRECTION_TEXT[direction]
        )}
      >
        <DirectionMark direction={direction} className="size-4" />
        {contractsText(qty)} {callWord(kind, side)}
      </p>
      <p className="mt-1 text-ui text-soft">
        {tickerName(ticker)}.{" "}
        {isOver ? "Closed, waiting for the result." : goalWords(holding)}
      </p>
      <dl className="mt-3 divide-y text-ui">
        <Row label="Entry price">
          {cents(entry)} each, {paidDollars(position.cost)} in all
        </Row>
        {!isOver && (
          <Row label="Sells for now">
            {exit === null ? (
              <span className="text-muted-foreground">No price right now</span>
            ) : (
              cents(exit)
            )}
          </Row>
        )}
        {!isOver && ifSold !== null && (
          <Row label="Profit if sold now">
            <Amount amount={ifSold} />
          </Row>
        )}
        <Row label={`Profit if ${callWord(kind, side)} wins`}>
          <Amount amount={ifWon} />
        </Row>
        <Row label={`Profit if ${callWord(kind, other)} wins`}>
          <Amount amount={ifLost} />
        </Row>
        {closeTs !== null && !isOver && (
          <Row label="Closes">{timeOfDay(closeTs)}</Row>
        )}
      </dl>
    </li>
  )
}

function HoldingPanel() {
  const { holdings } = useLiveView()
  return (
    <Panel title="Holding" description="What the bot owns right now">
      {holdings.length === 0 ? (
        <EmptyState
          size="small"
          title="Nothing"
          description="No contract is open."
        />
      ) : (
        <ul className="grid gap-3">
          {holdings.map((holding) => (
            <HoldingCard key={holding.ticker} holding={holding} />
          ))}
        </ul>
      )}
    </Panel>
  )
}

function WaitingPanel({ children }: { children: React.ReactNode }) {
  const { waiting } = useLiveView()
  return (
    <Panel
      title="Waiting orders"
      description="Each expires within seconds unless the bot renews it"
    >
      {waiting.length === 0 ? (
        <EmptyState
          size="small"
          title="None"
          description="Nothing is waiting in the book."
        />
      ) : (
        <ul className={cn(CARD, "divide-y px-5 text-ui")}>
          {waiting.map((each) => (
            <WaitingRow key={each.order.clientId} waiting={each} />
          ))}
        </ul>
      )}
      {children}
    </Panel>
  )
}

function WaitingRow({
  waiting: { order, kind, verb, side, price },
}: {
  waiting: Waiting
}) {
  return (
    <li className="grid gap-0.5 py-3">
      <p className="font-medium">
        {verb} {contractsText(order.qty)} <SideMark kind={kind} side={side} />{" "}
        at {cents(price)}
      </p>
      <p className="text-muted-foreground tabular-nums">
        {tickerName(order.ticker)}, {contractsText(order.filledQty)} of{" "}
        {contractsText(order.qty)} filled. {order.reason}
      </p>
    </li>
  )
}

/* The minutes of the contract */

const CELL_LOOK: Record<Cell["state"], string> = {
  bought: "border-transparent",
  held_back: "border-warn bg-warn-wash",
  passed: "bg-card",
  deciding: "border-border-strong bg-card",
  unknown: "border-dashed",
  ahead: "border-dashed text-muted-foreground",
}

function MinuteCell({ cell }: { cell: Cell }) {
  const { state, turn, minutesLeft, decision } = cell
  const side = decision?.side ?? null
  return (
    <li
      className={cn(
        "grid min-w-0 content-start gap-1 rounded-lg border p-2 text-xs",
        CELL_LOOK[state],
        state === "bought" && (side === "yes" ? "bg-up-wash" : "bg-down-wash")
      )}
    >
      <span className="tabular-nums">
        <time dateTime={new Date(turn).toISOString()}>{timeOfDay(turn)}</time>
        <span className="sr-only">, {minutesLeft} minutes left. </span>
      </span>
      <span className="font-medium">{cellWord(cell)}</span>
      {decision !== null && side !== null && (
        <>
          <span className="flex flex-wrap items-baseline gap-x-1.5">
            <SideMark side={side} />
            {decision.odds !== null && (
              <span className="tabular-nums">{odds(decision.odds)}</span>
            )}
          </span>
          <span className="flex flex-wrap gap-x-1.5 text-soft tabular-nums">
            {decision.price !== null && <span>{cents(decision.price)}</span>}
            {decision.edge !== null && (
              <span>
                <span className="sr-only">edge </span>
                {signedCents(decision.edge)}
              </span>
            )}
          </span>
        </>
      )}
    </li>
  )
}

function Minutes({ commit }: { commit: string | null }) {
  const { cells, tellsTurns, live, told, part, parts } = useLiveView()
  if (cells.length === 0) return null
  const needed = (live ?? told)?.needed ?? null
  return (
    <Panel
      title={
        parts.length > 1
          ? `Every decision on this ${nameInSentence(marketName(part.series, part.rule))} contract`
          : "Every decision on this contract"
      }
      description={`The bot decides once a minute. Each box shows the better side, its odds, its price and its edge after the fee${needed === null ? "" : `, which has to reach ${cents(needed)}`}`}
    >
      <ol className="grid grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))] gap-2">
        {cells.map((cell) => (
          <MinuteCell key={cell.turn} cell={cell} />
        ))}
      </ol>
      {!tellsTurns && (
        <p className="mt-4 max-w-[80ch] text-ui text-muted-foreground">
          This bot is an older version that tells only what it buys. To see
          every decision here, update its server:{" "}
          <code className="font-mono wrap-anywhere select-all">
            {updateCommand(commit)}
          </code>
        </p>
      )}
    </Panel>
  )
}

/* The last results */

const RESULTS_SHOWN = 5

/** One line, so that the tab stays about now. Everything else is in the history. */
function LastResults({
  record,
  failed,
  onHistory,
}: {
  record: TradeRecord | null
  failed: string | null
  onHistory: () => void
}) {
  const ready = record?.state === "ready" ? record : null
  const settled = ready?.all.recent.filter(({ pnl }) => pnl !== null) ?? []
  const nothing = ready
    ? "None yet."
    : record === null && failed === null
      ? "They are on their way."
      : "They could not be read."
  return (
    <section
      aria-label="Last results"
      className="flex flex-wrap items-baseline gap-x-5 gap-y-2 border-t pt-5 text-ui"
    >
      <h2 className="font-medium">Last results</h2>
      {settled.length === 0 ? (
        <p className="text-muted-foreground">{nothing}</p>
      ) : (
        <ul className="flex flex-wrap gap-x-5 gap-y-2">
          {settled.slice(0, RESULTS_SHOWN).map(({ ticker, pnl }) => (
            <li key={ticker} className="whitespace-nowrap">
              <span className="text-muted-foreground tabular-nums">
                {tickerName(ticker)}
              </span>{" "}
              <Amount amount={pnl ?? 0} />
            </li>
          ))}
        </ul>
      )}
      <Button
        variant="outline"
        onClick={onHistory}
        className="touch-target sm:ml-auto"
      >
        Show the history
      </Button>
    </section>
  )
}
