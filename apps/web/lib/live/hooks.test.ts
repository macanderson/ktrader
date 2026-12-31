import type { Desk } from "@ktrader/core"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import { createPracticeSource } from "../../worker/practice-source"
import { startSession } from "../../worker/session"
import {
  fixedSource,
  LiveSourceContext,
  useDesk,
  useLive,
  useLiveState,
  useOrders,
  useProblem,
} from "./index"
import type { Live, LiveSource } from "./index"
import { DEFAULT_SETTINGS } from "./settings"

/** One desk of the made-up market. */
function practiceDesk(): Desk {
  vi.useFakeTimers({ now: Date.UTC(2026, 11, 28, 19, 37, 30, 120) })
  let desk: Desk | null = null
  const session = startSession({
    settings: DEFAULT_SETTINGS,
    visible: true,
    createSource: createPracticeSource,
    post: (update) => {
      desk = update.desk ?? desk
    },
  })
  session.stop()
  vi.useRealTimers()
  if (!desk) throw new Error("no desk has arrived")
  return desk
}

/** What a page would say with these hooks. */
function Words() {
  const state = useLiveState()
  const problem = useProblem()
  const close = useDesk((desk) => desk.current?.spec.closeTs ?? null)
  const live = useLive()
  const alerts = live.state === "ready" ? live.alerts.length : 0
  const orders = useOrders().length
  return [
    state,
    `all ${live.state}`,
    `problem ${problem}`,
    `close ${close}`,
    `${alerts} alerts`,
    `${orders} orders`,
  ].join(", ")
}

/** The page as the server sends it. */
const page = (source: LiveSource): string =>
  renderToStaticMarkup(
    createElement(LiveSourceContext, { value: source }, createElement(Words))
  )

describe("what the hooks give a page", () => {
  it("is the one picture a sample passes in, on the server too", () => {
    const desk = practiceDesk()
    const live: Live = { state: "ready", desk, alerts: [], orders: [] }
    expect(page(fixedSource(live))).toBe(
      `ready, all ready, problem null, close ${desk.current?.spec.closeTs}, 0 alerts, 0 orders`
    )
    expect(desk.current?.spec.closeTs).toBe(Date.UTC(2026, 11, 28, 19, 45))
  })

  it("is nothing while a sample is connecting, and the reason while it is off", () => {
    expect(page(fixedSource({ state: "connecting" }))).toBe(
      "connecting, all connecting, problem null, close null, 0 alerts, 0 orders"
    )
    expect(page(fixedSource({ state: "off", problem: "unsupported" }))).toBe(
      "off, all off, problem unsupported, close null, 0 alerts, 0 orders"
    )
  })

  it("is the server's side of a source: connecting, whatever the browser will see", () => {
    const desk = practiceDesk()
    const text = page({
      get: () => ({ state: "ready", desk, alerts: [], orders: [] }),
      getServer: () => ({ state: "connecting" }),
      subscribe: () => () => undefined,
    })
    expect(text).toBe(
      "connecting, all connecting, problem null, close null, 0 alerts, 0 orders"
    )
  })

  it("reads the worker's store when no sample is in its place, and waits on the server", () => {
    expect(renderToStaticMarkup(createElement(Words))).toBe(
      "connecting, all connecting, problem null, close null, 0 alerts, 0 orders"
    )
  })
})
