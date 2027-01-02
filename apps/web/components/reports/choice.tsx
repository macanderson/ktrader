"use client"

import { Checkbox } from "@ktrader/ui/components/checkbox"
import { Folded } from "@ktrader/ui/kit/folded"
import * as React from "react"

import type { StatementBot, StatementMoney } from "@/app/reports/api"

/**
 * Which bots the statement is about. None chosen is the whole account with real money, and the
 * main paper bot on paper: many bots on paper make the same trade, so nobody adds them by default.
 */
export function BotChoice({
  money,
  bots,
  chosen,
  onChange,
}: {
  money: StatementMoney
  /** Every bot with this money. */
  bots: readonly StatementBot[]
  /** Those that the statement shows now. */
  chosen: readonly string[]
  onChange: (bots: string[] | null) => void
}) {
  const id = React.useId()
  const names = bots
    .filter((bot) => chosen.includes(bot.id))
    .map(({ name }) => name)
  const said =
    names.length === 0
      ? "the whole account"
      : names.length > 2
        ? `${names.length} chosen`
        : names.join(" and ")
  return (
    <Folded title={`Bots: ${said}`}>
      <fieldset>
        <legend className="mb-3 text-ui text-muted-foreground">
          {money === "paper"
            ? "Each bot on paper has an account of its own. Two bots can make the same trade, and then it counts twice."
            : "Without a choice it is the whole account. The bots share one balance, so a statement of some bots has none."}
        </legend>
        <ul className="grid max-h-72 gap-x-8 gap-y-3 overflow-y-auto sm:grid-cols-2 xl:grid-cols-3">
          {bots.map((bot) => {
            const isOn = chosen.includes(bot.id)
            return (
              <li key={bot.id}>
                <label
                  htmlFor={`${id}-${bot.id}`}
                  className="flex items-start gap-2.5 text-ui"
                >
                  <Checkbox
                    id={`${id}-${bot.id}`}
                    className="mt-0.5"
                    checked={isOn}
                    onCheckedChange={() => {
                      const next = isOn
                        ? chosen.filter((one) => one !== bot.id)
                        : [...chosen, bot.id]
                      onChange(next.length === 0 ? null : next)
                    }}
                  />
                  {bot.name}
                </label>
              </li>
            )
          })}
        </ul>
      </fieldset>
    </Folded>
  )
}
