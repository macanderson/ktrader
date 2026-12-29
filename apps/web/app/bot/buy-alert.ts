"use client"

import * as React from "react"

import { alertOfBuy, useSettings } from "@/lib/live"

import type { BotHistory, BotReading } from "./api"
import { buysNow, createBuyWatch } from "./live"
import { buyNews } from "./live-words"

/**
 * Tells the owner of every buy of the bot, once, for as long as the page is open.
 * Where they asked for it, the page also looks for one while nobody looks at it.
 */
export function useBuyAlert({
  reading,
  history,
  hasLooked,
  now,
  watch,
}: {
  reading: BotReading
  history: BotHistory | null
  /** Whether the history has been asked for. An older bot tells its buys only there. */
  hasLooked: boolean
  now: number
  /** Asks for the bot's status if it is about to say something new. */
  watch: () => void
}): void {
  const [{ botAlerts }] = useSettings()
  const [newBuys] = React.useState(createBuyWatch)
  React.useEffect(() => {
    if (!hasLooked) return
    for (const buy of newBuys(buysNow(reading, history, now), now)) {
      const news = buyNews(buy)
      if (news !== null) alertOfBuy(news)
    }
  }, [newBuys, reading, history, hasLooked, now])

  React.useEffect(() => {
    if (!botAlerts || typeof Worker === "undefined") return
    const beat = new Worker(
      new URL("../../worker/beat.worker.ts", import.meta.url),
      { type: "module" }
    )
    beat.onmessage = watch
    return () => beat.terminate()
  }, [botAlerts, watch])
}
