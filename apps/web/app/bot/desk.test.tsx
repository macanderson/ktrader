import { renderToStaticMarkup } from "react-dom/server"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import type * as UseNow from "@ktrader/ui/hooks/use-now"

import type { BotReading } from "./api"
import { Desk } from "./desk"
import type * as Store from "./store"

const NOW = Date.UTC(2026, 11, 28, 19, 22, 30)

const { shown } = vi.hoisted(() => ({ shown: { now: 0 } }))
vi.mock("next/navigation", () => ({
  usePathname: () => "/bot",
  useSearchParams: () => new URLSearchParams(),
}))
vi.mock("@/components/views/bot", () => ({
  BotView({ now }: { now: number }) {
    shown.now = now
    return null
  },
}))
vi.mock("./live-log", () => ({ LiveLog: () => null }))
vi.mock("./buy-alert", () => ({ useBuyAlert: () => undefined }))
vi.mock("./use-trading", () => ({
  useTrading: () => ({ trading: null, problem: null }),
}))
// Without a browser no effect runs and every clock is null, so both are done here.
vi.mock("@ktrader/ui/hooks/use-now", async (original) => ({
  ...(await original<typeof UseNow>()),
  useNow: (clock: UseNow.Clock) => clock.read(),
}))
vi.mock("./store", async (original) => {
  const store = await original<typeof Store>()
  return {
    ...store,
    createDesk(options: Store.DeskOptions) {
      const desk = store.createDesk({
        ...options,
        onSeen: () => () => undefined,
      })
      desk.start()
      return desk
    },
  }
})
/** The live prices have shown that this device is 90 seconds slow. */
vi.mock("@/components/live-provider", () => ({
  useClock: () => Date.now() + 90_000,
}))

beforeEach(() => {
  vi.useFakeTimers({ now: NOW - 90_000 })
})
afterEach(() => {
  vi.useRealTimers()
})

it("counts on from a reading by the clock that heard it, on a device whose clock is wrong", () => {
  const reading = {
    side: "paper",
    now: NOW,
    storage: "memory",
    control: {},
    controlProblem: null,
    status: null,
    statusUnreachable: false,
  } as unknown as BotReading
  renderToStaticMarkup(
    <Desk initial={reading} trading={new Promise(() => undefined)} />
  )
  expect(shown.now).toBe(NOW)
})
