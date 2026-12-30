import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

import { jsonLog, reasonOf } from "./log"
import { redact } from "./redact"

/** The first line of a key. Put together here, so that no file looks as if it held one. */
const keyBegins = (kind: string): string => `-----BEGIN ${kind}-----`

const SECRETS = [
  "Could not reach postgresql://owner:made-up@db.example.com/main now.",
  "Token vercel_blob_rw_madeUp_123 is refused.",
  `${keyBegins("PRIVATE KEY")}\nmadeup\n-----END PRIVATE KEY-----`,
].join(" ")
const HIDDEN = /made-?up/i

describe("keys in a text", () => {
  it("shows no address with a login, no token and no key", () => {
    expect(redact(SECRETS)).toBe(
      "Could not reach [an address was here] now. Token [a token was here] is refused. [a key was here]"
    )
  })

  it.each([
    "postgresql://owner:made/up@db.example.com/main",
    "postgresql://owner:p@made-up@db.example.com/main",
    "https://made-up@example.com",
    `${keyBegins("RSA PRIVATE KEY")}\\nmadeup`,
  ])("also hides %s", (text) => {
    expect(redact(`Refused: ${text}`)).not.toMatch(HIDDEN)
  })

  it("leaves other texts as they are", () => {
    for (const text of [
      "Prices arrive live from Kalshi.",
      "See https://example.com/@ktrader/bot.",
    ])
      expect(redact(text)).toBe(text)
  })
})

describe("the output of the process", () => {
  it("hides the keys in every message", () => {
    const lines: string[] = []
    jsonLog(
      () => 0,
      () => null,
      (line) => lines.push(line)
    )("error", SECRETS, { event: "unhandled" })
    expect(lines.join("")).toContain("[an address was here]")
    expect(lines.join("")).not.toMatch(HIDDEN)
    expect(reasonOf(new Error(SECRETS))).not.toMatch(HIDDEN)
  })

  it.each(["throw error", "await Promise.reject(error)"])(
    "ends with one clean line when nothing else can write it: %s",
    (fails) => {
      const crash = new URL("./crash.ts", import.meta.url).href
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "--input-type=module",
          "--eval",
          `await import(${JSON.stringify(crash)})
           const error = new Error(${JSON.stringify(SECRETS)})
           ${fails}`,
        ],
        {
          cwd: fileURLToPath(new URL("..", import.meta.url)),
          encoding: "utf8",
        }
      )
      expect(stdout + stderr).not.toMatch(HIDDEN)
      expect(JSON.parse(stdout)).toMatchObject({
        level: "error",
        event: "crashed",
        message: expect.stringContaining("[an address was here]") as string,
      })
      expect(status).toBe(1)
    }
  )
})
