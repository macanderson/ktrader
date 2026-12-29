import { describe, expect, it } from "vitest"

import { sha256 } from "./sha256"

describe("sha256", () => {
  it.each<[string, string, string]>([
    [
      "nothing",
      "",
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    ],
    [
      "the standard's first example",
      "abc",
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    ],
    [
      "the standard's second example, in two blocks",
      "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq",
      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1",
    ],
    [
      "the longest text that fits in one block",
      "a".repeat(55),
      "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318",
    ],
    [
      "a full block",
      "a".repeat(64),
      "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb",
    ],
    [
      "many blocks",
      "a".repeat(1_000),
      "41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3",
    ],
    [
      "characters of two, three and four bytes",
      "5¢ é € 😀",
      "e0d084e3eec5e0145ad1202e4387104bc2fde22f329e6fd3c1fd9e99c26d57f4",
    ],
  ])("%s", (_name, text, hash) => {
    expect(sha256(text)).toBe(hash)
  })

  it("takes half a character for a broken one, like every encoder", () => {
    expect(sha256("\ud800")).toBe(sha256("\ufffd"))
  })
})
