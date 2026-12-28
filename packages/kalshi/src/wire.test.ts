import { describe, expect, it } from "vitest"

import {
  asRow,
  optional,
  readFrame,
  readLevels,
  readMoney,
  readNumber,
  readPrice,
  readQty,
  readRows,
  readSide,
  readText,
  readTime,
  WireError,
} from "./wire"

describe("reading fields", () => {
  it("keeps prices, sizes and money exact", () => {
    const row = { price: "0.0730", size: "-54.01", fee: "0.012345" }
    expect(readPrice(row, "price")).toBe(730)
    expect(readQty(row, "size")).toBe(-5_401)
    expect(readMoney(row, "fee")).toBe(12_345)
  })

  it.each<[string, () => unknown]>([
    ["a price above $1", () => readPrice({ x: "1.0001" }, "x")],
    ["a price below zero", () => readPrice({ x: "-0.0100" }, "x")],
    ["a price finer than the scale", () => readPrice({ x: "0.12345" }, "x")],
    ["a price as a number", () => readPrice({ x: 0.42 }, "x")],
    ["a size with a comma", () => readQty({ x: "1,000.00" }, "x")],
    ["a missing text", () => readText({}, "x")],
    ["an empty text", () => readText({ x: "" }, "x")],
    ["a number as text", () => readNumber({ x: "5" }, "x")],
    ["not a number", () => readNumber({ x: NaN }, "x")],
    ["a date that is none", () => readTime({ x: "soon" }, "x")],
    ["a side that is none", () => readSide({ x: "maybe" }, "x")],
    ["a list that is none", () => readRows({ x: "no" }, "x")],
    ["a list of the wrong things", () => readRows({ x: [1] }, "x")],
    ["a level without a size", () => readLevels({ x: [["0.10"]] }, "x")],
    ["a level that is no pair", () => readLevels({ x: ["0.10"] }, "x")],
    ["a list in place of an object", () => asRow([], "x")],
  ])("refuses %s", (_, read) => {
    expect(read).toThrow(WireError)
  })

  it("names the field and what was in it", () => {
    expect(() => readPrice({ yes_bid: "abc" }, "yes_bid")).toThrow(
      'Kalshi sent "abc" as "yes_bid"'
    )
    expect(() => readPrice({}, "yes_bid")).toThrow(
      'Kalshi sent nothing as "yes_bid"'
    )
    // Not the whole of it, which can be long.
    expect(() => readFrame("x".repeat(5_000))).toThrow(/^.{80,120}$/)
  })

  it("treats missing, null and empty alike, but not zero", () => {
    expect(optional(readText, {}, "x")).toBeNull()
    expect(optional(readText, { x: null }, "x")).toBeNull()
    expect(optional(readText, { x: "" }, "x")).toBeNull()
    expect(optional(readNumber, { x: 0 }, "x")).toBe(0)
    // Present but wrong is still an error.
    expect(() => optional(readNumber, { x: "0" }, "x")).toThrow(WireError)
    expect(readRows({}, "x")).toEqual([])
    expect(readLevels({}, "x")).toEqual([])
  })
})

describe("readFrame", () => {
  it("reads the envelope and leaves the message alone", () => {
    const text =
      '{"id":4,"sid":2,"seq":7,"type":"ok","sending_ts_ms":1799000000123,"msg":{"a":1},"new_field":true}'
    expect(readFrame(text)).toEqual({
      type: "ok",
      id: 4,
      sid: 2,
      seq: 7,
      sentTs: 1_799_000_000_123,
      msg: { a: 1 },
    })
    expect(readFrame('{"type":"unsubscribed","sid":2}')).toMatchObject({
      id: null,
      seq: null,
      sentTs: null,
      msg: undefined,
    })
  })

  it.each(["", "{", "[]", "null", "{}", '{"type":5}'])("refuses %j", (text) => {
    expect(() => readFrame(text)).toThrow(WireError)
  })
})
