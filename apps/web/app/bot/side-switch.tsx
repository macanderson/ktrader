"use client"

import { Segmented } from "@ktrader/ui/kit/segmented"
import { useRouter } from "next/navigation"

import { type BotSide, sidePath, SIDES } from "./side"

/** Changes the page over to the other bot. It shows the one whose numbers are on the page, until the other's have arrived. */
export function SideSwitch({ side }: { side: BotSide }) {
  const router = useRouter()
  return (
    <Segmented
      label="Which bot to show"
      segments={[...SIDES]}
      value={side}
      onChange={(next) => router.push(sidePath(next), { scroll: false })}
    />
  )
}
