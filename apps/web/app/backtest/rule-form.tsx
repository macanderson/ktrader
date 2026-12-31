"use client"

import type { Entry, OrderStyle, Sizing, Stance } from "@ktrader/core"
import * as React from "react"
import { Explain } from "@ktrader/ui/kit/explain"
import type { Choice, Choices } from "@ktrader/ui/kit/field"
import { NumberField, SelectField, SwitchField } from "@ktrader/ui/kit/field"

import type { Draft } from "@/lib/backtest/draft"
import {
  valueAt,
  withEntry,
  withNumber,
  withOrder,
  withSize,
  withValue,
} from "@/lib/backtest/draft"

const SIGNALS: Choice<Entry["kind"]>[] = [
  { value: "leader", label: "One side is ahead" },
  { value: "price_move", label: "The contract moved" },
  { value: "bitcoin_move", label: "Bitcoin moved" },
  { value: "last_window", label: "The last window moved far" },
  { value: "big_orders", label: "Big orders bought one side" },
  { value: "edge", label: "The odds beat the price" },
  { value: "always", label: "No signal: always buy" },
]

/** What to do about a move, in the words that fit each signal. */
const STANCES: Partial<Record<Entry["kind"], Choices<Stance>>> = {
  price_move: [
    { value: "follow", label: "Go with it" },
    { value: "fade", label: "Bet that it snaps back" },
  ],
  bitcoin_move: [
    { value: "follow", label: "Go with it" },
    { value: "fade", label: "Bet that it snaps back" },
  ],
  last_window: [
    { value: "follow", label: "Bet that it goes on" },
    { value: "fade", label: "Bet that it turns around" },
  ],
  big_orders: [
    { value: "follow", label: "Join them" },
    { value: "fade", label: "Bet against them" },
  ],
}

const ORDERS: Choice<OrderStyle["kind"]>[] = [
  { value: "take", label: "Buy at once" },
  { value: "wait", label: "Leave an order waiting" },
]

const SIZES: Choice<Sizing["kind"]>[] = [
  { value: "contracts", label: "A number of contracts" },
  { value: "dollars", label: "An amount in dollars" },
  { value: "kelly", label: "A share of the Kelly stake" },
]

/** New York's nine to five, for whoever switches the hours on. */
const OFFICE_HOURS = { from: 9, to: 17 }

/**
 * Every setting of a rule. What is wrong shows below the field it is about, in
 * the words of the same check that decides whether the rule may run.
 */
export function RuleForm({
  draft,
  problems,
  onChange,
}: {
  draft: Draft
  problems: ReadonlyMap<string, string>
  onChange: (draft: Draft) => void
}) {
  const number = (
    path: string,
    label: string,
    unit?: string,
    hint?: string
  ) => {
    const value = valueAt(draft, path)
    return (
      <NumberField
        key={path}
        label={label}
        unit={unit}
        hint={hint}
        value={typeof value === "number" ? value : null}
        error={problems.get(path)}
        onChange={(next) => onChange(withNumber(draft, path, next))}
      />
    )
  }
  function select<T extends string>(
    path: string,
    label: string,
    choices: Choices<T>
  ) {
    const value = valueAt(draft, path)
    const chosen = choices.find((choice) => choice.value === value)
    return (
      <SelectField
        key={path}
        label={label}
        choices={choices}
        value={(chosen ?? choices[0]).value}
        error={problems.get(path)}
        onChange={(next) => onChange(withValue(draft, path, next))}
      />
    )
  }
  const flag = (path: string, label: string, hint?: string) => (
    <SwitchField
      key={path}
      label={label}
      hint={hint}
      error={problems.get(path)}
      checked={valueAt(draft, path) === true}
      onChange={(next) => onChange(withValue(draft, path, next))}
    />
  )

  const { entry, order, filters, size } = draft
  const stances = STANCES[entry.kind]
  return (
    <div className="grid gap-x-10 gap-y-8 @3xl/settings:grid-cols-2">
      <Group title="Buys when">
        <SelectField
          label="Signal"
          choices={SIGNALS}
          value={entry.kind}
          error={problems.get("entry.kind")}
          onChange={(kind) => onChange(withEntry(draft, kind))}
          className="col-span-full"
        />
        {entry.kind === "leader" &&
          select("entry.pick", "Buy the side that is", [
            { value: "leader", label: "Ahead" },
            { value: "trailer", label: "Behind" },
          ])}
        {entry.kind === "price_move" &&
          number("entry.move", "It moved at least", "¢")}
        {entry.kind === "bitcoin_move" &&
          number(
            "entry.bps",
            "It moved at least",
            "bp",
            "In hundredths of a percent: 5 is 0.05%."
          )}
        {entry.kind === "last_window" &&
          number(
            "entry.sd",
            "It moved at least",
            "sd",
            "In standard deviations."
          )}
        {entry.kind === "big_orders" &&
          number("entry.dollars", "They bought at least", "$")}
        {"seconds" in entry && number("entry.seconds", "Within", "s")}
        {stances && select("entry.stance", "Then", stances)}
        {entry.kind === "edge" &&
          number("entry.minEdge", "By at least, after the fee", "¢")}
        {entry.kind === "edge" &&
          number(
            "entry.maxEdge",
            "By less than, after the fee",
            "¢",
            "Empty for no highest edge."
          )}
        {entry.kind === "edge" &&
          select("entry.odds", "Which odds", [
            { value: "blended", label: "The combined odds" },
            { value: "model", label: "ktrader's own odds" },
          ])}
        {entry.kind === "always" &&
          select("entry.side", "Which side", [
            { value: "yes", label: "YES" },
            { value: "no", label: "NO" },
            { value: "both", label: "Both, as waiting orders" },
          ])}
      </Group>

      <Group title="Only with">
        {number("filters.secondsLeft.min", "Time left, at least", "s")}
        {number("filters.secondsLeft.max", "Time left, at most", "s")}
        {number("filters.price.min", "Price, at least", "¢")}
        {number("filters.price.max", "Price, at most", "¢")}
        {number("filters.maxSpread", "Spread, at most", "¢")}
        <div className="col-span-full grid gap-4">
          <SwitchField
            label="Only at certain hours"
            hint="New York time. Off means all day."
            checked={filters.hours !== null}
            onChange={(on) =>
              onChange(
                withValue(draft, "filters.hours", on ? OFFICE_HOURS : null)
              )
            }
          />
          {filters.hours !== null && (
            <div className="grid grid-cols-2 gap-x-4 gap-y-4">
              {number("filters.hours.from", "From hour", undefined, "0 to 23.")}
              {number(
                "filters.hours.to",
                "Until hour",
                undefined,
                "0 to 23, not included."
              )}
            </div>
          )}
          {flag("filters.skipNews", "Stay out around scheduled news")}
        </div>
      </Group>

      <Group title="Orders">
        <SelectField
          label="How it buys"
          choices={ORDERS}
          value={order.kind}
          error={problems.get("order.kind")}
          onChange={(kind) => onChange(withOrder(draft, kind))}
          className="col-span-full"
        />
        {order.kind === "take" &&
          number("order.maxSlippage", "Above the best offer, at most", "¢")}
        {order.kind === "wait" &&
          number("order.offset", "Better than the best bid by", "¢")}
        {order.kind === "wait" &&
          number("order.cancelAfter", "Gone after", "s")}
        {order.kind === "wait" &&
          number(
            "order.cancelOnMove",
            "Gone when Bitcoin moves against it",
            "bp",
            "In hundredths of a percent. Empty to leave the order."
          )}
        {number(
          "maxEntries",
          draft.market === "ladder" ? "Times per hour" : "Times per contract"
        )}
        {number("cooldown", "Pause in between", "s")}
      </Group>

      <Group
        title="Sells"
        explain="Whatever comes first. With all of it empty, it holds to the result."
      >
        {number("exit.target", "When it is up", "¢")}
        {number("exit.stop", "When it is down", "¢")}
        {number("exit.after", "After", "s")}
        {number("exit.beforeClose", "Before the close", "s")}
        {select("exit.targetStyle", "Sells at the target", [
          { value: "wait", label: "With a waiting order" },
          { value: "take", label: "At once" },
        ])}
        <div className="col-span-full">
          {flag("exit.onReversal", "Sell when the signal turns")}
        </div>
      </Group>

      <Group
        title="Size in the rule"
        explain="Only for the numbers on one contract and the list of trades. Your money above has sizes of its own."
      >
        <SelectField
          label="Size of an order"
          choices={SIZES}
          value={size.kind}
          onChange={(kind) => onChange(withSize(draft, kind))}
          className="col-span-full"
        />
        {size.kind === "contracts" && number("size.contracts", "Contracts")}
        {size.kind === "dollars" && number("size.dollars", "Dollars", "$")}
        {size.kind === "kelly" && (
          <>
            {number("size.fraction", "Share")}
            {number("size.bankroll", "Bankroll", "$")}
            {number(
              "size.cap",
              "At most",
              "$",
              "An order. Empty for no limit."
            )}
          </>
        )}
      </Group>
    </div>
  )
}

function Group({
  title,
  explain,
  children,
}: {
  title: string
  explain?: string
  children: React.ReactNode
}) {
  const id = React.useId()
  return (
    // The legend also holds the icon, which is no part of the name.
    <fieldset aria-labelledby={id} className="min-w-0">
      <legend className="mb-3 text-ui font-medium text-soft">
        <span className="flex items-center gap-1">
          <span id={id}>{title}</span>
          {explain && <Explain about={title}>{explain}</Explain>}
        </span>
      </legend>
      <div className="grid grid-cols-2 gap-x-4 gap-y-4">{children}</div>
    </fieldset>
  )
}
