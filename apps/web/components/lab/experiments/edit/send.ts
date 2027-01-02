"use client"

/**
 * The forms of the Lab ask for a capability by the same address as a program does, so each
 * change is checked and written down in one place only. Three things differ for a
 * person: the words of a refusal (`refusals.ts`), that nothing
 * is sent while the page shows made-up data, and that the page is read again after a change.
 */
import type { CapabilityName } from "@ktrader/capabilities/registry"
import type { Route } from "next"
import { useRouter } from "next/navigation"
import * as React from "react"

import type { Made } from "@/lib/lab/experiments/edit/commands"
import { refusalWords } from "@/lib/lab/experiments/edit/refusals"

const OFFLINE =
  "The server did not answer. Check the connection, then try again."
export const MADE_UP = "This page shows made-up data, so nothing was changed."

export type Ended =
  { ok: true; value: unknown } | { ok: false; reason: string; text: string }

/** Never rejects. */
export async function sendCapability(
  name: CapabilityName,
  input: unknown
): Promise<Ended> {
  try {
    const response = await fetch(`/api/capabilities/${name}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // The log of changes says with this that it came from a page.
        "X-Ktrader-Agent": "lab-page",
      },
      body: JSON.stringify(input),
    })
    const answer = (await response.json()) as {
      value?: unknown
      reason?: string
      error?: string
    }
    if (response.ok) return { ok: true, value: answer.value }
    const reason = answer.reason ?? ""
    return {
      ok: false,
      reason,
      text: refusalWords(reason) ?? answer.error ?? OFFLINE,
    }
  } catch {
    return { ok: false, reason: "offline", text: OFFLINE }
  }
}

/** One change at a time. After one that worked, `next` is opened or the page is read again. */
export function useChange(isPractice: boolean) {
  const router = useRouter()
  const [isSending, setSending] = React.useState(false)
  const [isReading, startReading] = React.useTransition()
  const [problem, setProblem] = React.useState<string | null>(null)
  async function change(
    name: CapabilityName,
    asked: Made,
    next?: Route
  ): Promise<Ended> {
    const refused = !asked.ok ? asked.problem : isPractice ? MADE_UP : null
    if (refused !== null || !asked.ok) {
      setProblem(refused)
      return { ok: false, reason: "form", text: refused ?? "" }
    }
    setProblem(null)
    setSending(true)
    const ended = await sendCapability(name, asked.input)
    setSending(false)
    if (!ended.ok) setProblem(ended.text)
    else
      startReading(() => {
        if (next === undefined) router.refresh()
        else router.push(next)
      })
    return ended
  }
  return { isBusy: isSending || isReading, problem, setProblem, change }
}
