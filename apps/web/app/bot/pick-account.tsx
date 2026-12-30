"use client"

/** The choice of the account at Kalshi that real money trades in. `kalshi-account.ts` says what there is to choose. */
import { Button } from "@ktrader/ui/components/button"
import { SelectField } from "@ktrader/ui/kit/field"
import { Panel } from "@ktrader/ui/kit/panel"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { Problem, type SendCommand, useSend } from "./actions"
import type { BotReading } from "./api"
import { accountPick, accountProblem } from "./kalshi-account"

export function PickAccount({
  reading,
  onCommand,
}: {
  reading: BotReading
  onCommand: SendCommand
}) {
  // Null until another account is picked, so that the field follows the bot.
  const [picked, setPicked] = React.useState<number | null>(null)
  const [done, setDone] = React.useState<string | null>(null)
  const { isSending, problem, send, forget } = useSend(onCommand, (sent) => {
    setPicked(null)
    setDone(sent.text)
  })
  const pick = accountPick(reading)
  const accounts = reading.status?.accounts
  if (pick === null || !accounts) return null
  const { choices, chosen, locked, note } = pick
  const subaccount = picked ?? chosen
  const refusal =
    subaccount === chosen ? null : accountProblem(accounts, subaccount)
  return (
    <Panel
      title="Kalshi account"
      description="Where the bot trades with real money. Each account has its own cash, orders and contracts"
    >
      <div className="grid gap-4 rounded-xl border bg-card p-5 md:p-7">
        <div className="grid max-w-md gap-4">
          <SelectField
            label="Account"
            value={String(subaccount)}
            onChange={(value) => {
              forget()
              setDone(null)
              setPicked(Number(value))
            }}
            choices={choices.map((one) => ({
              value: String(one.subaccount),
              label: one.label,
            }))}
            disabled={locked !== null || isSending}
            error={refusal}
            hint={locked ?? note}
          />
          {locked === null && (
            <Button
              variant="outline"
              disabled={
                subaccount === chosen || refusal !== null || isSending
              }
              onClick={() =>
                void send({ kind: "kalshi_account", subaccount })
              }
              className="touch-target justify-self-start"
            >
              {isSending ? "Changing" : "Trade in this account"}
            </Button>
          )}
        </div>
        <Problem problem={problem} />
        <p
          aria-live="polite"
          className={cn("text-ui font-medium", done === null && "sr-only")}
        >
          {done}
        </p>
      </div>
    </Panel>
  )
}
