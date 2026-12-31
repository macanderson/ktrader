"use client"

import type { ListedBot } from "@ktrader/core/bots/list"
import { InlineSelect } from "@ktrader/ui/kit/field"
import { useRouter } from "next/navigation"

import { botPath, SIDES } from "./side"
import { tabOf } from "./tabs"

/** What the switch knows of a bot. */
export type BotChoice = Pick<ListedBot, "id" | "name" | "side">

/** Changes the page over to another bot, with the same part of it open. It shows the one whose numbers are on the page, until the other's have arrived. */
export function BotSwitch({
  bots,
  shown,
}: {
  bots: readonly BotChoice[]
  shown: string
}) {
  const router = useRouter()
  return (
    <InlineSelect
      label="Which bot to show"
      value={shown}
      choices={SIDES.flatMap(({ value, label }) =>
        bots
          .filter(({ side }) => side === value)
          .map(({ id, name }) => ({ value: id, label: name, group: label }))
      )}
      onChange={(next) => {
        const { searchParams } = new URL(window.location.href)
        router.push(botPath(next, tabOf(searchParams.get("tab"))), {
          scroll: false,
        })
      }}
      className="rounded-lg border"
    />
  )
}
