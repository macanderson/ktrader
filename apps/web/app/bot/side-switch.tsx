"use client"

import { Segmented } from "@ktrader/ui/kit/segmented"
import { useRouter } from "next/navigation"

import { type BotSide, sidePath, SIDES } from "./side"
import { tabOf } from "./tabs"

/** Changes the page over to the other bot, with the same part of it open. It shows the one whose numbers are on the page, until the other's have arrived. */
export function SideSwitch({ side }: { side: BotSide }) {
  const router = useRouter()
  return (
    <Segmented
      label="Which bot to show"
      segments={[...SIDES]}
      value={side}
      onChange={(next) => {
        const { searchParams } = new URL(window.location.href)
        const tab = tabOf(searchParams.get("tab"))
        router.push(sidePath(next, tab), { scroll: false })
      }}
    />
  )
}
