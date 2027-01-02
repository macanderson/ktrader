/**
 * Readers for data that arrives from outside. A value of the wrong shape comes
 * back as null, undefined or an empty list, so every parser has to say what a
 * missing value means instead of crashing on it.
 */

/** Undefined when the text is not JSON. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

export function get(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined
}

export function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export function text(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

/** An address that is safe to link to. Null for anything else, such as a script. */
export function webAddress(value: unknown): string | null {
  const address = text(value)?.trim() ?? ""
  return /^https?:\/\//i.test(address) ? address : null
}

/** Exchanges send prices both as numbers and as strings. An empty string is not zero. */
export function num(value: unknown): number | null {
  const parsed =
    typeof value === "string" && value.trim() !== "" ? Number(value) : value
  return typeof parsed === "number" && Number.isFinite(parsed) ? parsed : null
}

/** The microseconds after the millisecond of a date such as "2027-01-05T14:30:00.123456Z": 456. */
export function microsOf(date: unknown): number {
  const [, fraction = ""] =
    (typeof date === "string" ? /\.(\d+)/.exec(date) : null) ?? []
  return Number(fraction.padEnd(6, "0").slice(3, 6))
}

/** Epoch milliseconds of a date in any format the platform reads. */
export function time(value: unknown): number | null {
  const ts = typeof value === "string" ? Date.parse(value) : NaN
  return Number.isNaN(ts) ? null : ts
}
