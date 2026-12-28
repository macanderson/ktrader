/** Reads the start and the title of every entry in a calendar file (iCalendar, RFC 5545). */
import { SourceError } from "../http"
import { newYorkTime } from "./event"

export interface CalendarEntry {
  ts: number
  title: string
}

export function parseCalendar(body: string): CalendarEntry[] {
  if (!body.startsWith("BEGIN:VCALENDAR"))
    throw new SourceError("The answer is not a calendar file.")
  // Long lines are folded: one that starts with a space continues the line before it.
  const [, ...entries] = body
    .replace(/\r?\n[ \t]/g, "")
    .split(/^BEGIN:VEVENT$/m)
  return entries.flatMap((entry) => {
    const title = /^SUMMARY(?:;[^:]*)?:(.+)$/m.exec(entry)?.[1]
    // An entry without a time of day has no moment to stay quiet around.
    const start =
      /^DTSTART(?:;[^:]*)?:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})\d{2}(Z?)/m.exec(
        entry
      )
    if (title === undefined || !start) return []
    const [, year, month, date, hour, minute, zone] = start
    const day = [year, month, date].join("-")
    const clock = [hour, minute].join(":")
    return [
      {
        // Both offices we read keep New York time when they do not write UTC.
        ts: zone ? Date.parse(`${day}T${clock}Z`) : newYorkTime(day, clock),
        title: title.replace(/\\([,;\\])/g, "$1").trim(),
      },
    ]
  })
}
