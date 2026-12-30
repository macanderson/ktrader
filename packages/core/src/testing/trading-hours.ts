import type { Stretch, Timetable } from "../trading-hours"

const DAY: readonly Stretch[] = [[570, 960]]

/** An invented market that closes for nights, weekends and Christmas: 9:30 AM to 4 PM in New York. */
export const CLOSES_AT_NIGHT: Timetable = {
  week: [[], DAY, DAY, DAY, DAY, DAY, []],
  days: { "2026-12-24": [[570, 780]], "2026-12-25": [] },
}
