import { readFileSync } from "node:fs"

import { newYork } from "@ktrader/core"
import { describe, expect, it } from "vitest"

import { SourceError } from "../http"
import type { Plan } from "./event"
import { KNOWN_FED_PLANS, readFedMeetings } from "./fed"
import { parseCalendar } from "./ics"
import { findReleases, KNOWN_RELEASES } from "./releases"

const sample = (name: string) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")

const when = (ts: number) => new Date(ts).toISOString().slice(0, 16)
const brief = (plans: readonly Plan[]) =>
  plans.map(({ ts, kind }) => `${when(ts)} ${kind}`)

describe("the Bureau of Labor Statistics", () => {
  it("lists the four reports that matter, in summer and in winter", () => {
    expect(brief(findReleases(parseCalendar(sample("bls.ics"))))).toEqual([
      "2026-07-14T12:30 cpi",
      "2026-12-01T15:00 jolts",
      "2026-12-04T13:30 jobs",
      "2026-12-10T13:30 cpi",
      "2026-12-15T13:30 ppi",
    ])
  })
})

describe("the Bureau of Economic Analysis", () => {
  it("lists first estimates of growth and the spending report", () => {
    expect(brief(findReleases(parseCalendar(sample("bea.ics"))))).toEqual([
      "2025-01-30T13:30 gdp",
      "2027-01-28T13:30 gdp",
      "2027-01-28T13:30 pce",
      "2027-04-29T12:30 pce",
    ])
  })
})

describe("parseCalendar", () => {
  it("joins folded lines and undoes escapes", () => {
    const titles = parseCalendar(sample("bea.ics")).map(({ title }) => title)
    expect(titles[1]).toBe(
      "Gross Domestic Product, 1st Quarter 2025 (Third Estimate), GDP by Industry, and Corporate Profits (Revised)"
    )
  })

  it("reads both kinds of line ending", () => {
    for (const name of ["bls.ics", "bea.ics"]) {
      const body = sample(name)
      expect(parseCalendar(body.replaceAll("\n", "\r\n"))).toEqual(
        parseCalendar(body)
      )
    }
  })

  it("leaves out entries without a time of day or a title", () => {
    const entry = (...lines: string[]) =>
      ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\n")
    const body = [
      "BEGIN:VCALENDAR",
      entry("DTSTART;VALUE=DATE:20270118", "SUMMARY:A holiday"),
      entry("DTSTART:20270118T133000Z"),
      entry("DTSTART:20270119T133000Z", "SUMMARY:A report"),
      "END:VCALENDAR",
    ].join("\n")
    expect(parseCalendar(body)).toEqual([
      { ts: Date.UTC(2027, 0, 19, 13, 30), title: "A report" },
    ])
  })

  it("refuses a web page", () => {
    expect(() => parseCalendar("<!DOCTYPE html><p>Denied</p>")).toThrow(
      SourceError
    )
  })
})

describe("the Federal Reserve", () => {
  const meetings = readFedMeetings(sample("fed-meetings.html"))

  it("announces its decision on the last day and explains it half an hour later", () => {
    const days = meetings
      .filter(({ kind }) => kind !== "fed-minutes")
      .map(({ ts, kind, minutes }) => [when(ts), kind, minutes])
    expect(days).toEqual([
      ["2025-12-10T19:00", "fed-decision", undefined],
      ["2025-12-10T19:30", "fed-press", 60],
      ["2024-05-01T18:00", "fed-decision", undefined],
      ["2024-05-01T18:30", "fed-press", 60],
      ["2027-01-27T19:00", "fed-decision", undefined],
      ["2027-01-27T19:30", "fed-press", 60],
      ["2027-03-17T18:00", "fed-decision", undefined],
      ["2027-03-17T18:30", "fed-press", 60],
      ["2027-11-17T19:00", "fed-decision", undefined],
      ["2027-11-17T19:30", "fed-press", 60],
    ])
  })

  it("publishes minutes three weeks later at the same time of day", () => {
    const minutes = meetings.filter(({ kind }) => kind === "fed-minutes")
    expect(minutes.map(({ ts }) => when(ts))).toEqual([
      "2025-12-31T19:00",
      "2024-05-22T18:00",
      "2027-02-17T19:00",
      "2027-04-07T18:00",
      "2027-12-08T19:00",
    ])
  })

  it("does not take a changed page for a year without meetings", () => {
    expect(() => readFedMeetings("<html><h4>2027 Meetings</h4>")).toThrow(
      SourceError
    )
    expect(() =>
      readFedMeetings("<html><h4>2027 FOMC Meetings</h4><p>Soon</p>")
    ).toThrow(SourceError)
  })
})

describe("the dates we know by heart", () => {
  it("are working days at the usual hour", () => {
    const hours: Record<string, string> = {
      cpi: "8:30",
      jobs: "8:30",
      ppi: "8:30",
      pce: "8:30",
      gdp: "8:30",
      jolts: "10:0",
      "fed-decision": "14:0",
      "fed-press": "14:30",
      "fed-minutes": "14:0",
    }
    for (const { ts, kind } of [...KNOWN_RELEASES, ...KNOWN_FED_PLANS]) {
      const { weekday, hour, minute } = newYork(ts)
      expect([1, 2, 3, 4, 5], when(ts)).toContain(weekday)
      expect(`${hour}:${minute}`, when(ts)).toBe(hours[kind])
    }
  })

  it("cover a year", () => {
    const count = (wanted: string) =>
      [...KNOWN_RELEASES, ...KNOWN_FED_PLANS].filter(
        ({ kind }) => kind === wanted
      ).length
    expect(["cpi", "jobs", "ppi", "jolts", "pce"].map(count)).toEqual([
      12, 12, 12, 12, 12,
    ])
    expect(count("gdp")).toBe(4)
    expect(count("fed-decision")).toBe(10)
  })
})
