import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { partOf, shareOut } from "./share-out.mjs"

/** @param {[string, number][]} pieces @param {number} count @param {number} [first] */
const share = (pieces, count, first) =>
  shareOut(pieces, ([name, seconds]) => ({ name, seconds }), count, first).map(
    (one) => one.map(([name]) => name).join("")
  )

describe("the shares", () => {
  it("have the longest pieces first and end at about the same time", () => {
    const four = /** @type {[string, number][]} */ (
      Object.entries({ a: 1, b: 5, c: 4, d: 2 })
    )
    assert.deepEqual(share(four, 2), ["ba", "cd"])
    // The first has something else to do for 10 seconds.
    assert.deepEqual(share(four, 2, 20), ["", "bcda"])
  })

  it("are the same in whichever order the pieces come", () => {
    const pieces = /** @type {[string, number][]} */ (
      Array.from({ length: 40 }, (_, i) => [`${i} `, i % 5])
    )
    assert.deepEqual(share(pieces, 7), share(pieces.toReversed(), 7))
    assert.equal(share(pieces, 7).join("").trim().split(" ").length, 40)
  })

  it("refuse what would lose a piece or run one twice", () => {
    const twice = /** @type {[string, number][]} */ ([
      ["a", 1],
      ["a", 2],
    ])
    assert.throws(() => share(twice, 2), /same name/)
    assert.throws(() => share([["a", 1]], 0), /between 0/)
  })
})

it("a share is named by its number and how many there are", () => {
  assert.deepEqual(partOf("2/6"), { index: 2, count: 6 })
  for (const wrong of [undefined, "", "2", "0/6", "7/6", "1/0", "a/b"])
    assert.throws(() => partOf(wrong), /names no share/)
})
