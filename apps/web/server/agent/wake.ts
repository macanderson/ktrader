/**
 * Tells what follows a conversation in this process that something new was saved, so that it
 * reads at once. Another server does not hear it, so everybody also looks by the clock. What
 * counts is always what is saved: this carries no data.
 */
import { EventEmitter } from "node:events"

/** On `globalThis`, because each route can load its own copy of this module. */
function bus(): EventEmitter {
  const shared = globalThis as { ktraderChatBus?: EventEmitter }
  return (shared.ktraderChatBus ??= new EventEmitter().setMaxListeners(0))
}

export const wake = (name: string): void => void bus().emit(name)

export interface Listener {
  /** Resolves when `name` was woken since the last wait, after `ms`, or when `signal` aborts. */
  wait(ms: number, signal: AbortSignal): Promise<void>
  /** Whether `name` was woken since this was last asked. */
  takeWoken(): boolean
  close(): void
}

/** Listen first and read then, or what is saved in between is heard only by the clock. */
export function listen(name: string): Listener {
  let isWoken = false
  let go = (): void => undefined
  const hear = (): void => {
    isWoken = true
    go()
  }
  bus().on(name, hear)
  return {
    async wait(ms, signal) {
      if (!isWoken && !signal.aborted)
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ms)
          go = () => {
            clearTimeout(timer)
            resolve()
          }
          signal.addEventListener("abort", go, { once: true })
        }).finally(() => signal.removeEventListener("abort", go))
      isWoken = false
    },
    takeWoken() {
      const was = isWoken
      isWoken = false
      return was
    },
    close: () => void bus().off(name, hear),
  }
}
