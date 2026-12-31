import type { CalendarEvent } from "@ktrader/core"

const HOUR = 3_600_000

/** A made-up number that is due at `ts`: a bot that skips news stays out for an hour on either side. */
export const newsAt = (id: string, ts: number): CalendarEvent => ({
  id,
  ts,
  title: "A made-up number",
  source: "Test",
  url: null,
  impact: 3,
  topic: "inflation",
  quietFrom: ts - HOUR,
  quietTo: ts + HOUR,
  exact: true,
})
