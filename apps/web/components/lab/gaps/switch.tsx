"use client"

import { Switch } from "@ktrader/ui/components/switch"
import { useRouter } from "next/navigation"
import * as React from "react"

const OFFLINE = "The server did not answer. Try again in a moment."

/** What went wrong, as a sentence, or null. Never rejects. */
async function send(isOn: boolean): Promise<string | null> {
  try {
    const response = await fetch("/api/gap-scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isOn }),
    })
    if (response.ok) return null
    const { error } = (await response.json()) as { error?: string }
    return error ?? OFFLINE
  } catch {
    return OFFLINE
  }
}

/** Switches the scanner. Its process follows within half a minute. */
export function GapScanSwitch({
  isOn,
  isPractice,
}: {
  isOn: boolean
  isPractice: boolean
}) {
  const router = useRouter()
  const [wanted, setWanted] = React.useState<boolean | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)
  const [isReading, startReading] = React.useTransition()
  const isBusy = wanted !== null || isReading
  const shown = wanted ?? isOn
  async function change(next: boolean): Promise<void> {
    setWanted(next)
    setProblem(null)
    const wrong = await send(next)
    setWanted(null)
    setProblem(wrong)
    if (wrong === null) startReading(() => router.refresh())
  }
  return (
    <div className="grid justify-items-end gap-1">
      <label className="inline-flex min-h-9 items-center gap-2 text-ui font-medium">
        {shown ? "On" : "Off"}
        <Switch
          aria-label="Scanner"
          checked={shown}
          disabled={isBusy || isPractice}
          onCheckedChange={(next) => void change(next)}
        />
      </label>
      {problem !== null && (
        <p role="alert" className="text-ui text-down">
          {problem}
        </p>
      )}
    </div>
  )
}
