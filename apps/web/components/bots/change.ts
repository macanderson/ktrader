"use client"

import * as React from "react"

import { refusalWords } from "@/app/bot/store"
import type { BotListChange, ListAnswer } from "@/app/bots/api"
import { changeList } from "@/app/bots/client"
import { ownerFetch } from "@/lib/owner/leave"

/** How a change of the list ended. */
export type Changed =
  { ok: true; value: ListAnswer } | { ok: false; text: string }

/** Asks for one change of the list. Never rejects. */
export type ChangeList = (change: BotListChange) => Promise<Changed>

/** The one that asks the server. */
export const askForChange: ChangeList = async (change) => {
  const reply = await changeList(ownerFetch, change)
  return reply.ok ? reply : { ok: false, text: refusalWords(reply.refusal) }
}

/** One change at a time from a dialog. `onDone` also gets a change that did not go all the way, such as a bot that was made and could not start: `problem` of its answer says why. */
export function useListChange(
  onChange: ChangeList,
  onDone: (answer: ListAnswer) => void
) {
  const [isSending, setSending] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  async function send(change: BotListChange): Promise<void> {
    setSending(true)
    setProblem(null)
    const changed = await onChange(change)
    setSending(false)
    if (changed.ok) onDone(changed.value)
    else setProblem(changed.text)
  }
  return { isSending, problem, send, forget: () => setProblem(null) }
}
