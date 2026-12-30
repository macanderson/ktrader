import { cva } from "class-variance-authority"
import { ArrowUpRightIcon } from "lucide-react"
import * as React from "react"

import { DIRECTION_TEXT, DirectionMark } from "@ktrader/ui/kit/direction"
import { EdgeChip } from "@ktrader/ui/kit/edge-chip"
import { holds, PriceRow, rowsAround } from "@ktrader/ui/kit/ladder-table"
import type { ContractRow } from "@ktrader/ui/lib/contract"
import { cents, odds } from "@ktrader/ui/lib/format"
import { priceOf } from "@ktrader/ui/lib/score"
import { cn } from "@ktrader/ui/lib/utils"
import {
  blockOf,
  callWord,
  contractName,
  levelName,
  sideWord,
} from "@ktrader/ui/lib/words"

/** The columns that a phone does without. */
const PRICE_NOW = "hidden @min-[26rem]/picks:table-cell"
const EDGE = "hidden @min-[31rem]/picks:table-cell"

/** What is always said under the table, and what is said only while a row calls for it. */
const NOTE =
  "Buy at that price or less. Sell at that price or more, or hold to the result. A filled price is worth buying now."
const BLOCKED_NOTE = "A word in place of a price says why to wait."
const UNPROVEN_NOTE = "*\u00a0ktrader's own odds, which results do not back."

/*
 * The two columns that change with the market keep the width of their longest text, so that
 * nothing beside them moves: "DOWN >99.9%*" or "YES >99.9%*", and "Buy YES 99.9¢".
 * A small phone has no room for that and the dot beside the word, so the dot goes there: the word has its colour.
 * `e2e/live.e2e.ts` puts those texts in and measures.
 */
const buyIn = cva(
  "inline-block min-w-28 rounded-md px-1 py-0.5 @min-[26rem]/picks:min-w-29 @min-[26rem]/picks:px-1.5",
  {
    variants: {
      call: {
        yes: "bg-up-solid font-semibold text-up-ink",
        no: "bg-down-solid font-semibold text-down-ink",
        none: "",
      },
    },
  }
)

/**
 * Every contract with ktrader's pick: how it is likely to end, which side to buy,
 * the most to pay and the price to sell at. Only a call is filled in, and says "Buy".
 */
export function PickTable({
  rows: all,
  most = all.length,
  price = null,
  caption,
  linkTo,
  className,
}: {
  rows: readonly ContractRow[]
  /** Show only this many, those around the price. */
  most?: number
  /** The Bitcoin index, to mark its place between levels. Null leaves the mark out. */
  price?: number | null
  /** What the rows are, for screen readers. */
  caption: string
  linkTo: (ticker: string) => string
  className?: string
}) {
  const { rows, slot } = rowsAround(all, most, price)
  const kind = rows[0]?.spec.kind
  const isUnproven = rows.some(({ plan }) => plan?.proven === false)
  const isBlocked = rows.some(({ score, plan }) => blockOf(score, plan))
  return (
    <div className={cn("@container/picks", className)}>
      <div
        role="group"
        aria-label={caption}
        tabIndex={0}
        className="relative overflow-x-auto"
      >
        <table className="w-full border-separate border-spacing-0 figure text-ui">
          <caption className="sr-only">{caption}</caption>
          <thead className="font-sans text-muted-foreground">
            <tr className="[&>th]:border-b [&>th]:border-border-strong [&>th]:pb-2 [&>th]:pl-1.5 [&>th]:text-right [&>th]:eyebrow [&>th]:whitespace-nowrap @min-[26rem]/picks:[&>th]:pl-2.5">
              <th scope="col" className="pl-0! text-left!">
                {kind === "above"
                  ? "Above"
                  : kind === "range"
                    ? "Between"
                    : "Contract"}
              </th>
              <th scope="col" className="text-left!">
                Likely finish
              </th>
              <th scope="col" className={PRICE_NOW}>
                Price now
              </th>
              <th scope="col">Buy at</th>
              <th scope="col">Sell at</th>
              <th scope="col" className={EDGE}>
                Edge ¢
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => {
              const here = price !== null && holds(row, price)
              return (
                <React.Fragment key={row.spec.ticker}>
                  {i === slot && price !== null && (
                    <PriceRow price={price} inside={here} />
                  )}
                  <Pick row={row} here={here} href={linkTo(row.spec.ticker)} />
                </React.Fragment>
              )
            })}
            {slot === rows.length && price !== null && (
              <PriceRow price={price} />
            )}
          </tbody>
        </table>
      </div>
      <div className="mt-3 text-xs text-muted-foreground">
        <p>{NOTE}</p>
        <Sometimes text={BLOCKED_NOTE} shown={isBlocked} />
        <Sometimes text={UNPROVEN_NOTE} shown={isUnproven} />
      </div>
    </div>
  )
}

/**
 * A sentence that the odds bring and take by the second. It has a place of its own that
 * stays when it goes, so that it never moves what follows it. While it is away the style
 * sheet draws it unseen, so that nobody finds or hears it.
 */
function Sometimes({ text, shown }: { text: string; shown: boolean }) {
  return (
    <p
      data-text={text}
      className="empty:invisible empty:before:content-[attr(data-text)]"
    >
      {shown && text}
    </p>
  )
}

function Pick({
  row: { spec, quote, score, plan },
  here,
  href,
}: {
  row: ContractRow
  /** Bitcoin is in this range now. */
  here: boolean
  href: string
}) {
  const block = blockOf(score, plan)
  const call = score.verdict.kind === "trade" ? score.verdict.side : null
  const { kind } = spec
  const price = plan && priceOf(plan.side, quote)
  // Nearly certain or without a price: there to complete the picture, not to act on.
  const settled = call === null && (!plan || plan.finishOdds > 0.97)
  const isBacked = !settled && plan?.proven === true
  const finish = plan?.finish === "yes" ? "up" : "down"
  return (
    <tr
      className={cn(
        "group/pick h-9 hover:bg-muted/60 pointer-coarse:h-11 [&>*]:border-b [&>td]:pl-1 [&>td]:text-right [&>td]:whitespace-nowrap @min-[26rem]/picks:[&>td]:pl-2.5",
        settled && "text-muted-foreground",
        here && "bg-muted"
      )}
    >
      {/* Where there is no room a long name takes two lines, so that both prices stay in sight. */}
      <th scope="row" className="text-left font-medium">
        <a
          href={href}
          target="_blank"
          rel="noopener noreferrer"
          className="flex min-h-9 items-center rounded-md hover:underline pointer-coarse:min-h-11"
        >
          <LinkName
            name={kind === "updown" ? contractName(spec) : levelName(spec)}
          />
        </a>
      </th>
      <td className="text-left!">
        {plan ? (
          <span
            data-reserved={kind === "updown" ? "DOWN" : "YES"}
            className={cn(
              "inline-flex items-center gap-1.5",
              kind === "updown"
                ? "min-w-23 @min-[26rem]/picks:min-w-27"
                : "min-w-21 @min-[26rem]/picks:min-w-25"
            )}
          >
            <DirectionMark
              direction={finish}
              className={cn(
                "size-2 @max-[26rem]/picks:hidden",
                isBacked && DIRECTION_TEXT[finish]
              )}
            />
            <span
              className={cn("font-medium", isBacked && DIRECTION_TEXT[finish])}
            >
              {callWord(kind, plan.finish)}
            </span>
            {odds(plan.finishOdds)}
            {!plan.proven && "*"}
          </span>
        ) : (
          <Missing />
        )}
      </td>
      <td className={PRICE_NOW}>
        {price === null ? <Missing /> : cents(price)}
      </td>
      <td>
        <span
          data-reserved="Buy YES 99.9¢"
          className={buyIn({ call: call ?? "none" })}
        >
          {plan === null || plan.buyUpTo === null ? (
            <Missing />
          ) : block !== null ? (
            <span className="font-sans text-muted-foreground">{block}</span>
          ) : (
            <>
              {call !== null && "Buy "}
              {sideWord(plan.side)} {cents(plan.buyUpTo)}
            </>
          )}
        </span>
      </td>
      <td>
        <span className="inline-block min-w-11">
          {plan === null || plan.buyUpTo === null ? (
            <Missing />
          ) : plan.sellFrom === null ? (
            "Hold"
          ) : (
            cents(plan.sellFrom)
          )}
        </span>
      </td>
      <td className={EDGE}>
        <EdgeChip
          edge={plan?.edge ?? null}
          side={plan?.side ?? "yes"}
          call={call !== null}
        />
      </td>
    </tr>
  )
}

/**
 * The arrow stays with the last word. A range takes two lines on a phone, and
 * beside them the arrow would need room that the prices need.
 */
function LinkName({ name }: { name: string }) {
  const last = Math.max(name.lastIndexOf(" "), name.lastIndexOf("–")) + 1
  return (
    <span>
      {name.slice(0, last)}
      <span className="whitespace-nowrap">
        {name.slice(last)}
        <ArrowUpRightIcon
          aria-hidden="true"
          className="ml-1 inline size-3.5 align-[-0.125em] text-muted-foreground group-hover/pick:text-foreground"
        />
      </span>{" "}
      <span className="sr-only">(opens Kalshi in a new tab)</span>
    </span>
  )
}

function Missing() {
  return (
    <>
      <span aria-hidden="true">–</span>
      <span className="sr-only">not available</span>
    </>
  )
}
