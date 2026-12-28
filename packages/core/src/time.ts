/**
 * New York time. Kalshi names its hourly contracts after it, US data is released
 * by it, and trading days, daily loss limits and statistics all turn over with it.
 */
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const formatter = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  hourCycle: "h23",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
})

export interface WallClock {
  year: number
  /** 1 to 12 */
  month: number
  day: number
  /** 0 to 23 */
  hour: number
  minute: number
  second: number
  /** 0 Sunday to 6 Saturday */
  weekday: number
  /** Minutes east of UTC: -240 in summer, -300 in winter. */
  offset: number
}

/** The offset only changes on a full hour, so one lookup per hour is enough. */
const offsets = new Map<number, number>()

function offsetAt(ts: number): number {
  const hour = Math.floor(ts / HOUR)
  const known = offsets.get(hour)
  if (known !== undefined) return known
  const part: Record<string, number> = {}
  for (const { type, value } of formatter.formatToParts(hour * HOUR))
    part[type] = Number(value)
  const wall = Date.UTC(
    part.year ?? 0,
    (part.month ?? 1) - 1,
    part.day,
    (part.hour ?? 0) % 24,
    part.minute,
    part.second
  )
  const offset = Math.round((wall - hour * HOUR) / MINUTE)
  if (offsets.size > 20_000) offsets.clear()
  offsets.set(hour, offset)
  return offset
}

/** What a clock on a New York wall shows at this instant. */
export function newYork(ts: number): WallClock {
  const offset = offsetAt(ts)
  const wall = new Date(ts + offset * MINUTE)
  return {
    year: wall.getUTCFullYear(),
    month: wall.getUTCMonth() + 1,
    day: wall.getUTCDate(),
    hour: wall.getUTCHours(),
    minute: wall.getUTCMinutes(),
    second: wall.getUTCSeconds(),
    weekday: wall.getUTCDay(),
    offset,
  }
}

/**
 * The instant a New York clock shows this time. Null for the hour skipped in
 * spring. In autumn one hour happens twice: `second` picks the later one.
 */
export function fromNewYork(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute = 0,
  second = false
): number | null {
  const wall = Date.UTC(year, month - 1, day, hour, minute)
  const matches = [240, 300]
    .map((behind) => wall + behind * MINUTE)
    .filter((ts) => ts + offsetAt(ts) * MINUTE === wall)
  return (second ? matches[1] : matches[0]) ?? null
}

/** "2026-12-27": the New York date, used as the key for a trading day. */
export function newYorkDay(ts: number): string {
  return new Date(ts + offsetAt(ts) * MINUTE).toISOString().slice(0, 10)
}

/** Midnight in New York at the start of the day containing `ts`. */
export function newYorkDayStart(ts: number): number {
  const { year, month, day } = newYork(ts)
  return fromNewYork(year, month, day, 0) ?? ts
}
