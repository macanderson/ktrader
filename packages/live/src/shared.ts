/**
 * One hub for everyone in this process. The first listener starts it, and it
 * stops shortly after the last one has left, so that a page that reloads finds
 * it still running.
 */
import { systemClock } from "./clock"
import type { Clock } from "./clock"
import type { Hub, Listener } from "./hub"

const LINGER = 10_000

export interface SharedHub {
  /** Tells the listener how things stand, then everything that happens. Returns the way out. */
  join(listener: Listener): () => void
}

export function shareHub(
  create: () => Hub,
  clock: Clock = systemClock
): SharedHub {
  let hub: Hub | null = null
  let listeners = 0
  let emptySince = 0
  let cancelStop: (() => void) | null = null

  function stop(): void {
    hub?.stop()
    hub = null
  }

  return {
    join(listener) {
      cancelStop?.()
      cancelStop = null
      // A server without requests can be frozen, timers included. What it knew is then long out of date.
      if (listeners === 0 && clock.now() - emptySince >= LINGER) stop()
      if (!hub) {
        hub = create()
        hub.start()
      }
      listeners++
      hub.snapshot().forEach(listener)
      const leave = hub.on(listener)

      let left = false
      return () => {
        if (left) return
        left = true
        leave()
        listeners--
        if (listeners > 0) return
        emptySince = clock.now()
        cancelStop = clock.after(LINGER, stop)
      }
    },
  }
}
