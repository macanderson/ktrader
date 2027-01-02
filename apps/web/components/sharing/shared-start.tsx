"use client"

/** Starting one shared strategy: play money or real money, and the most that it may lose. */
import { DOLLAR } from "@ktrader/core/units"
import { Button } from "@ktrader/ui/components/button"
import { Checkbox } from "@ktrader/ui/components/checkbox"
import { LoadingSteps } from "@ktrader/ui/kit/brand"
import { ChoiceCards } from "@ktrader/ui/kit/choice-cards"
import { NumberField } from "@ktrader/ui/kit/field"
import { plainDollars } from "@ktrader/ui/lib/format"
import * as React from "react"

import type { SharedShown, SharedStartAsked } from "@/lib/sharing/api"
import { RISK } from "@/lib/sharing/words"

type Money = SharedStartAsked["money"]

export function SharedStart({
  name,
  shown: { start, realMoneyNeeds, whyNotNow },
  isBusy,
  onStart,
  onCancel,
}: {
  name: string
  shown: SharedShown
  isBusy: boolean
  onStart: (asked: Omit<SharedStartAsked, "id">) => void
  onCancel: () => void
}) {
  const [money, setMoney] = React.useState<Money>("paper")
  const [most, setMost] = React.useState<number | null>(start.careful / DOLLAR)
  const [confirms, setConfirms] = React.useState(false)
  const confirmId = React.useId()
  const least = start.least / DOLLAR
  const all = start.account / DOLLAR
  const problem =
    most !== null && Number.isInteger(most) && most >= least && most <= all
      ? null
      : `Give a whole number of dollars from ${least} to ${all}.`
  const isReal = money === "real"
  const isBlocked = isReal && realMoneyNeeds.length > 0
  return (
    <form
      aria-label={`Start ${name}`}
      className="grid gap-5 rounded-xl border p-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (most === null || problem || isBlocked) return
        onStart({ money, mostToLose: most, confirms: isReal && confirms })
      }}
    >
      <ChoiceCards<Money>
        label="What it trades with"
        value={money}
        onChange={setMoney}
        disabled={isBusy}
        choices={[
          {
            value: "paper",
            label: "Play money",
            detail: `${plainDollars(start.account)} that is not real. You cannot lose anything.`,
          },
          {
            value: "real",
            label: "Real money",
            detail: "Your own money at Kalshi. You can lose it.",
          },
        ]}
      />
      {isBlocked ? (
        <div role="status" className="grid gap-2 rounded-lg bg-muted p-3">
          <p className="text-ui font-medium">
            Real money is not possible yet. It still needs:
          </p>
          <ul className="grid list-disc gap-1 pl-5 text-ui text-soft">
            {realMoneyNeeds.map((need) => (
              <li key={need}>{need}</li>
            ))}
          </ul>
        </div>
      ) : (
        <>
          <NumberField
            label="The most it may lose in all"
            value={most}
            onChange={setMost}
            unit="dollars"
            disabled={isBusy}
            error={problem}
            fact={`It puts at most a tenth of this into one trade, loses at most half of it in a day, and then stops by itself.`}
          />
          {isReal && (
            <div className="flex items-start gap-3">
              <Checkbox
                id={confirmId}
                checked={confirms}
                onCheckedChange={setConfirms}
                disabled={isBusy}
                className="mt-0.5"
              />
              <label htmlFor={confirmId} className="text-ui">
                I understand that I can lose{" "}
                {plainDollars((most ?? 0) * DOLLAR)} of my own money, and I can
                afford that.
              </label>
            </div>
          )}
        </>
      )}
      {isReal && <p className="text-ui text-soft">{RISK}</p>}
      {whyNotNow && (
        <p role="status" className="text-ui font-medium">
          {whyNotNow}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          size="lg"
          className="touch-target"
          disabled={
            isBusy ||
            isBlocked ||
            problem !== null ||
            whyNotNow !== null ||
            (isReal && !confirms)
          }
        >
          {isBusy && <LoadingSteps aria-hidden="true" />}
          {isReal ? "Start with real money" : "Start with play money"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="lg"
          className="touch-target"
          disabled={isBusy}
          onClick={onCancel}
        >
          Cancel
        </Button>
      </div>
    </form>
  )
}
