"use client"

import type { ContractChoice } from "@ktrader/kalshi/contract-choice"
import { Segmented } from "@ktrader/ui/kit/segmented"
import { useRouter } from "next/navigation"
import * as React from "react"

import { ContractChoiceBar } from "@/components/contract-choice"

import { journalPath, type Show } from "./address"

const SEGMENTS: { value: Show; label: string }[] = [
  { value: "scored", label: "Scored" },
  { value: "calls", label: "Calls" },
  { value: "all", label: "All" },
]

/** Which predictions the list shows: the one per contract that is scored, the calls, or all that the database has. */
export function JournalFilter({
  show,
  choice,
}: {
  show: Show
  choice: ContractChoice
}) {
  const router = useRouter()
  return (
    <Segmented
      label="Which predictions to list"
      segments={SEGMENTS}
      value={show}
      onChange={(next) =>
        router.push(journalPath(next, null, choice), { scroll: false })
      }
    />
  )
}

/** Which contracts the page is about. The server works out every number for them, so a press loads the page again. */
export function JournalContracts({
  show,
  tickers,
  choice,
}: {
  show: Show
  tickers: readonly string[]
  choice: ContractChoice
}) {
  const router = useRouter()
  // Pressed at once, while the numbers are still on their way.
  const [shown, setShown] = React.useOptimistic(choice)
  const [isLoading, startTransition] = React.useTransition()
  return (
    <div aria-busy={isLoading} className="mb-6 empty:hidden">
      <ContractChoiceBar
        tickers={tickers}
        choice={shown}
        onChange={(next) =>
          startTransition(() => {
            setShown(next)
            router.push(journalPath(show, null, next), { scroll: false })
          })
        }
      />
    </div>
  )
}
