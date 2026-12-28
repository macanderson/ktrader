import type { CalendarEvent } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { eventNotice } from "./event-notice"

const MINUTE = 60_000
const RELEASE = Date.UTC(2026, 11, 10, 13, 30)

const release: CalendarEvent = {
  id: "sample",
  ts: RELEASE,
  title: "Consumer prices",
  source: "Sample office",
  url: null,
  impact: 3,
  topic: "inflation",
  quietFrom: RELEASE - 15 * MINUTE,
  quietTo: RELEASE + 30 * MINUTE,
  exact: true,
}

const noticeAt = (minutes: number) =>
  eventNotice(release, RELEASE + minutes * MINUTE)

describe("the warning about an event", () => {
  it("comes an hour ahead", () => {
    expect(noticeAt(-61)).toBeNull()
    expect(noticeAt(-60)).toBe("near")
    expect(noticeAt(-16)).toBe("near")
  })

  it("covers exactly the quiet time, before and after the event", () => {
    expect(noticeAt(-15)).toBe("quiet")
    expect(noticeAt(0)).toBe("quiet")
    expect(noticeAt(29)).toBe("quiet")
    expect(noticeAt(30)).toBeNull()
  })

  it("covers a quiet time that starts earlier than an hour ahead", () => {
    const early = { ...release, quietFrom: RELEASE - 120 * MINUTE }
    expect(eventNotice(early, RELEASE - 90 * MINUTE)).toBe("quiet")
  })
})
