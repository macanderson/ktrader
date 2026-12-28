/**
 * Reads Kalshi's JSON without trusting it. Safe in the browser.
 *
 * A field that is missing or malformed stops here, with an error that names it,
 * instead of turning into a wrong price somewhere else. Fields we do not know
 * are ignored, because Kalshi adds new ones without notice.
 */
import { parseFixed, PRICE_ONE } from "@ktrader/core"
import type { Micros, Price, Qty, Side } from "@ktrader/core"

/** Kalshi sent something this code does not understand. */
export class WireError extends Error {
  override readonly name = "WireError"
}

export type Row = Record<string, unknown>

function refuse(field: string, value: unknown): never {
  const shown = value === undefined ? "nothing" : JSON.stringify(value)
  throw new WireError(`Kalshi sent ${shown.slice(0, 80)} as "${field}"`)
}

export function asRow(value: unknown, name: string): Row {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Row)
    : refuse(name, value)
}

/** Reads a field that may not be there. Kalshi leaves it out, sends null or sends "". */
export function optional<T>(
  read: (row: Row, field: string) => T,
  row: Row,
  field: string
): T | null {
  const value = row[field]
  return value === undefined || value === null || value === ""
    ? null
    : read(row, field)
}

export function readText(row: Row, field: string): string {
  const value = row[field]
  return typeof value === "string" && value !== ""
    ? value
    : refuse(field, value)
}

export function readNumber(row: Row, field: string): number {
  const value = row[field]
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : refuse(field, value)
}

export function readFlag(row: Row, field: string): boolean {
  const value = row[field]
  return typeof value === "boolean" ? value : refuse(field, value)
}

export function readList(row: Row, field: string): unknown[] {
  const value = row[field]
  return Array.isArray(value) ? (value as unknown[]) : refuse(field, value)
}

/** An array of objects. An empty one may be missing altogether. */
export const readRows = (row: Row, field: string): Row[] =>
  (optional(readList, row, field) ?? []).map((item) => asRow(item, field))

function readFixed(row: Row, field: string, decimals: number): number {
  const value = row[field]
  if (typeof value !== "string") return refuse(field, value)
  try {
    return parseFixed(value, decimals)
  } catch {
    return refuse(field, value)
  }
}

/** Dollars as text, "0.4200", between 0 and $1. */
export function readPrice(row: Row, field: string): Price {
  const price = readFixed(row, field, 4)
  return price >= 0 && price <= PRICE_ONE ? price : refuse(field, row[field])
}

/** Contracts as text, "12.00". Changes to an order book can be below zero. */
export const readQty = (row: Row, field: string): Qty =>
  readFixed(row, field, 2)

/** An amount of money as text, "12.345600". */
export const readMoney = (row: Row, field: string): Micros =>
  readFixed(row, field, 6)

/** A date as text, as epoch milliseconds. */
export function readTime(row: Row, field: string): number {
  const ts = Date.parse(readText(row, field))
  return Number.isNaN(ts) ? refuse(field, row[field]) : ts
}

/** Epoch seconds, as epoch milliseconds. */
export const readSeconds = (row: Row, field: string): number =>
  readNumber(row, field) * 1_000

export function readSide(row: Row, field: string): Side {
  const value = row[field]
  return value === "yes" || value === "no" ? value : refuse(field, value)
}

/** Price levels: [["0.0800", "300.00"], ...]. An empty side is left out. */
export function readLevels(row: Row, field: string): [Price, Qty][] {
  return (optional(readList, row, field) ?? []).map((level) => {
    const [price, qty] = Array.isArray(level) ? (level as unknown[]) : []
    const pair = { price, qty }
    return [readPrice(pair, "price"), readQty(pair, "qty")]
  })
}

export function parseJson(text: string, name: string): Row {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return refuse(name, text)
  }
  return asRow(value, name)
}

/** One message from the socket. */
export interface Frame {
  type: string
  /** The command this answers. */
  id: number | null
  /** The subscription it belongs to, and its place in that subscription's sequence. */
  sid: number | null
  seq: number | null
  /** When Kalshi sent it. */
  sentTs: number | null
  msg: unknown
}

export function readFrame(text: string): Frame {
  const row = parseJson(text, "message")
  return {
    type: readText(row, "type"),
    id: optional(readNumber, row, "id"),
    sid: optional(readNumber, row, "sid"),
    seq: optional(readNumber, row, "seq"),
    sentTs: optional(readNumber, row, "sending_ts_ms"),
    msg: row.msg,
  }
}
