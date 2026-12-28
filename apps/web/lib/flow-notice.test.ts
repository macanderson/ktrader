import type { FlowState } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { emptyOrdersNotice, flowNotice } from "./flow-notice"

/** 10:03 AM in New York, on a winter day. */
const LATE = Date.UTC(2026, 11, 28, 15, 3)

const LIVE = { isConnected: true, isWindowOpen: true }
const CLOSED = { isConnected: true, isWindowOpen: false }
const OFF = { isConnected: false, isWindowOpen: true }

const said = (flowState: FlowState, flowFrom: number | null = null) =>
  flowNotice({ flowState, flowFrom }, LIVE)

describe("the words in place of a window's trades", () => {
  it("says nothing when there are trades to show", () => {
    expect(said("some")).toBeNull()
    expect(said("some", LATE)).toBeNull()
  })

  it("says that nobody traded only when that is known", () => {
    expect(said("none")).toEqual({
      title: "No trades yet",
      description: "Nobody has traded in this window so far.",
    })
    const others: FlowState[] = ["not_open", "waiting", "unknown"]
    for (const state of others)
      expect(said(state)?.title).not.toBe("No trades yet")
    for (const page of [LIVE, CLOSED, OFF])
      expect(flowNotice(null, page)?.title).not.toBe("No trades yet")
  })

  it("says since when nobody traded, when the trades from before are missing", () => {
    expect(said("none", LATE)?.description).toBe(
      "Nobody has traded since 10:03 AM. Trades from before are missing."
    )
  })

  it("says that the trades are not known when nobody has vouched for them", () => {
    expect(said("unknown")).toEqual({
      title: "Trades are not known right now",
      description:
        "ktrader has heard nothing about this window's trades for a while. People may have traded since.",
    })
  })

  it("says that it is waiting while the first answer is on its way", () => {
    expect(said("waiting")).toEqual({
      title: "Waiting for trades",
      description: "Kalshi has not sent this window's trades yet.",
    })
  })

  it("waits as well for a window that is open by the clock and missing on the desk", () => {
    expect(flowNotice(null, LIVE)).toEqual(said("waiting"))
  })

  it("says that there is no window only when none is open", () => {
    expect(flowNotice(null, CLOSED)).toEqual({
      title: "No open window",
      description: "Every order counts from the moment a window opens.",
    })
    expect(said("not_open")).toEqual(flowNotice(null, CLOSED))
  })

  it("blames the connection first, whatever the last desk said", () => {
    const off = flowNotice(null, OFF)
    expect(off).toEqual({
      title: "Trades are not connected",
      description: "Every order counts once live prices arrive.",
    })
    expect(flowNotice({ flowState: "none", flowFrom: null }, OFF)).toEqual(off)
    expect(flowNotice({ flowState: "some", flowFrom: null }, OFF)).toEqual(off)
  })

  it("has a different title for every reason", () => {
    const titles = [
      flowNotice(null, OFF),
      flowNotice(null, CLOSED),
      said("waiting"),
      said("unknown"),
      said("none"),
    ].map((notice) => notice?.title)
    expect(new Set(titles).size).toBe(5)
  })
})

describe("the words in an empty list of a window's orders", () => {
  const listed = (
    flowState: FlowState,
    size: "big" | "all",
    flowFrom: number | null = null
  ) => emptyOrdersNotice({ flowState, flowFrom }, LIVE, size)

  it("says that there were no big orders only when the trades are known", () => {
    expect(listed("some", "big")).toEqual({
      title: "No big orders so far",
      description: "Whale and mega orders are listed here as they trade.",
    })
    expect(listed("some", "big", LATE).description).toBe(
      "Whale and mega orders are listed here as they trade. Orders from before 10:03 AM are missing."
    )
  })

  it("says why there is nothing to list in every other case", () => {
    const others: FlowState[] = ["not_open", "waiting", "unknown", "none"]
    for (const state of others)
      for (const size of ["big", "all"] as const) {
        expect(listed(state, size)).toEqual(said(state))
        expect(listed(state, size, LATE)).toEqual(said(state, LATE))
      }
    for (const page of [OFF, CLOSED, LIVE])
      expect(emptyOrdersNotice(null, page, "big")).toEqual(
        flowNotice(null, page)
      )
  })

  it("does not say that nobody traded while trades wait to become an order", () => {
    expect(listed("some", "all")).toEqual({
      title: "No finished orders yet",
      description: "An order is listed once all of its trades are in.",
    })
  })
})
