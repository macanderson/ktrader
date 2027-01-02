/** Starts and stops the watch as its switch says. Off is how it begins and what it is without one. */
import type { Clock } from "@ktrader/live/clock"

import { type Log, reasonOf } from "./log"

const LOOK_EVERY_MS = 20_000

export interface SwitchOptions {
  isOn: () => Promise<boolean>
  start: () => Promise<{ stop: () => Promise<void> }>
  clock: Clock
  log: Log
}

/** Returns what ends it all, once everything is saved. */
export function followSwitch({
  isOn,
  start,
  clock,
  log,
}: SwitchOptions): () => Promise<void> {
  let running: { stop: () => Promise<void> } | null = null
  let isOver = false
  const look = async (): Promise<void> => {
    try {
      const wanted = !isOver && (await isOn())
      if (wanted && !running) {
        log("info", "The gap scanner is switched on.")
        running = await start()
      } else if (!wanted && running) {
        const before = running
        running = null
        await before.stop()
        log("info", "The gap scanner has stopped and saved what it found.")
      }
    } catch (error) {
      // It goes on as it was: a store that does not answer says nothing about the switch.
      log("warn", `The switch could not be followed: ${reasonOf(error)}`)
    }
  }
  let turn = look()
  let isWaiting = false
  const again = (): void => {
    if (isWaiting) return
    isWaiting = true
    turn = turn.then(look).finally(() => {
      isWaiting = false
    })
  }
  const stopLooking = clock.every(LOOK_EVERY_MS, again)
  return async () => {
    isOver = true
    stopLooking()
    await turn
    await look()
  }
}
