import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { Linter } from "eslint"
import tseslint from "typescript-eslint"

import { deterministic, deterministicApp } from "./library.js"

const RULES = [
  "no-restricted-globals",
  "no-restricted-properties",
  "no-restricted-syntax",
]

/**
 * What the rules for deterministic code say about one file.
 *
 * @param {string} file
 * @param {string} code
 * @param {typeof deterministic} [rules]
 */
const problems = (file, code, rules = deterministic) =>
  new Linter()
    .verify(
      code,
      [
        {
          files: ["**/*.ts"],
          languageOptions: { parser: tseslint.parser },
        },
        ...rules,
      ],
      file
    )
    .filter(({ fatal, ruleId, message }) => {
      assert.ok(!fatal, message)
      return ruleId !== null && RULES.includes(ruleId)
    })
    .map(({ message }) => message)

describe("code that must be deterministic", () => {
  for (const code of [
    "const at = Date.now()",
    "const at = new Date()",
    "const at = Date.parse(Date())",
    "const at = performance.now()",
    "const part = Math.random()",
    "const id = crypto.randomUUID()",
    "crypto.getRandomValues(new Uint8Array(8))",
    'const answer = await fetch("https://example.com")',
    'const line = new WebSocket("wss://example.com")',
    "const call = new XMLHttpRequest()",
    "setTimeout(done, 5)",
    "setInterval(done, 5)",
    "const zone = process.env.TZ",
    "const width = window.innerWidth",
    "const root = document.body",
    'const saved = localStorage.getItem("a")',
    "const id = globalThis.crypto.randomUUID()",
    'await self.fetch("/a")',
    "setImmediate(done)",
    "const agent = navigator.userAgent",
    'const saved = sessionStorage.getItem("a")',
    'const news = new EventSource("/a")',
    'import { randomUUID } from "node:crypto"',
    'import { randomInt } from "crypto"',
    'import { setTimeout } from "node:timers/promises"',
    'const fs = await import("node:fs")',
    'export { randomBytes } from "node:crypto"',
    'export * from "timers/promises"',
  ]) {
    it(`may not say: ${code}`, () => {
      assert.equal(problems("src/a.ts", code).length, 1)
    })
    it(`may say it in a test: ${code}`, () => {
      assert.deepEqual(problems("src/a.test.ts", code), [])
    })
  }

  for (const code of [
    "const at = new Date(now)",
    "const text = new Date(now).toISOString()",
    "function f(window: number, process: string) { return [window, process] }",
    "const first = counts.window.document",
    'import { a } from "./crypto"',
    'import { b } from "events-of-ours"',
    "export const at = 1",
  ])
    it(`may say: ${code}`, () => {
      assert.deepEqual(problems("src/a.ts", code), [])
    })
})

describe("an app", () => {
  it("may use the network, its environment and Node", () => {
    for (const code of [
      "await fetch(process.env.URL)",
      'import { readFile } from "node:fs/promises"',
    ])
      assert.deepEqual(problems("src/a.ts", code, deterministicApp), [])
  })

  it("still may not read the clock", () => {
    for (const code of ["const at = Date.now()", "const at = Date()"])
      assert.equal(problems("src/a.ts", code, deterministicApp).length, 1)
  })
})
