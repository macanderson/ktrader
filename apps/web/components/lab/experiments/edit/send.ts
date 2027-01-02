"use client"

/**
 * The forms of the Lab ask for a capability by the same address as a program does, so each
 * change is checked and written down in one place only. Three things differ for a
 * person: the words of a refusal, since the ones of a capability name commands, that nothing
 * is sent while the page shows made-up data, and that the page is read again after a change.
 */
import type { CapabilityName } from "@ktrader/capabilities/registry"
import type { Route } from "next"
import { useRouter } from "next/navigation"
import * as React from "react"

import type { Made } from "@/lib/lab/experiments/edit/commands"

const OFFLINE =
  "The server did not answer. Check the connection, then try again."
export const MADE_UP = "This page shows made-up data, so nothing was changed."

/** What a person reads in place of the words for an agent, by the reason of the refusal. */
const REFUSALS: Readonly<Record<string, string>> = {
  tested_already:
    "This was tested already: another experiment has the same subject, data and difference. Look it up in the list.",
  id_taken: "Another experiment has this short name. Choose another one.",
  no_experiment: "This experiment is not in the registry.",
  plan_fixed:
    "There is a reading, so the plan is fixed. Register a new experiment that goes on from this one.",
  not_whole: "Say what came out: a verdict and a result.",
  contradicts_judge:
    "The reading that decides says the opposite. Choose what it says, or add a reading that corrects it.",
  judged_on_sealed_weeks:
    "It rests on the weeks that are held back, so nobody writes down how it ends before the January test.",
  reading_not_added:
    "This reading is there already, or there is one that decides.",
  judged_already:
    "There is a reading that decides already. Test new days with a new experiment.",
  done_already: "It is done, so it takes no reading that decides.",
  other_metric:
    "The plan names another number that decides. Measure that one, or add this reading as one that only looks.",
  no_version: "There is no such version of a strategy.",
  drops_done: "A step that is done stays in the list, so nothing was changed.",
  follows_nothing:
    "The experiment that this one goes on from is not in the registry.",
  no_lab_token:
    "The server has no key for GitHub yet, so it cannot start a study. Set LAB_GITHUB_TOKEN, or let an agent work on it.",
  no_database: "No database is connected, so nothing was changed.",
  no_experiment_registry:
    "The database has no table for experiments yet. It comes with the next deploy.",
}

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
      text: REFUSALS[reason] ?? answer.error ?? OFFLINE,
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
