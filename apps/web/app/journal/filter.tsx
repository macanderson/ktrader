"use client"

import { Segmented } from "@ktrader/ui/kit/segmented"
import { useRouter } from "next/navigation"

import { journalPath, type Show } from "./address"

const SEGMENTS: { value: Show; label: string }[] = [
  { value: "scored", label: "Scored" },
  { value: "calls", label: "Calls" },
  { value: "all", label: "All" },
]

/** Which predictions the list shows: the one per contract that is scored, the calls, or all that the database has. */
export function JournalFilter({ show }: { show: Show }) {
  const router = useRouter()
  return (
    <Segmented
      label="Which predictions to list"
      segments={SEGMENTS}
      value={show}
      onChange={(next) => router.push(journalPath(next), { scroll: false })}
    />
  )
}
