import { spawnSync } from "node:child_process"
import { closeSync, openSync } from "node:fs"
import { devNull } from "node:os"
import { fileURLToPath } from "node:url"

import { describe, expect, it, vi } from "vitest"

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

  it.each([
    ["a key without its first line", "Read bWFkZXVwbGluZW9uZQ and stopped."],
    ["the last line of a key", "Read bWFkZXVwbGluZXR3bw and stopped."],
    ["the name of a key", "Key made-up-key-id is unknown."],
    ["a password after the question mark", "No login with p w/made-up."],
    ["the same password as it is written", "Asked for p%20w%2Fmade-up."],
  ])("hides %s when it is in the bot's settings", (_what, text) => {
    const clean = redact(text, {
      KALSHI_API_KEY_ID: "made-up-key-id",
      KALSHI_PRIVATE_KEY: `${keyBegins("PRIVATE KEY")}\nbWFkZXVwbGluZW9uZQ\\nbWFkZXVwbGluZXR3bw\n-----END PRIVATE KEY-----`,
      DATABASE_URL:
        "postgresql://db.example.com/main?user=owner&password=p%20w%2Fmade-up",
    })
    expect(clean).toContain("[a secret was here]")
    expect(clean).not.toMatch(/made-up|bWFk/)
  })

  it.each([
    "getaddrinfo ENOTFOUND made-up-documents-123456789012.s3.us-east-2.amazonaws.com",
    "No access to arn:aws:s3:::made-up-documents-123456789012/bot/status.json",
  ])("hides the bucket, whose name holds the AWS account: %s", (text) => {
    vi.stubEnv("DOCUMENTS_BUCKET", "made-up-documents-123456789012")
    try {
      const reason = reasonOf(new Error(text))
      expect(reason).toContain("[a secret was here]")
      expect(reason).not.toContain("123456789012")
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([
    // What S3 says when it refuses: the account stands in the ARN of the caller, not only in the bucket.
    'User: arn:aws:sts::123456789012:assumed-role/bot/i-0 is not authorized to perform: s3:GetObject on resource: "arn:aws:s3:::made-up-documents-123456789012/bot/status.json"',
    "No answer from https://sqs.us-east-2.amazonaws.com/123456789012/orders",
  ])("hides the account where it stands without the bucket: %s", (text) => {
    const clean = redact(text, {
      DOCUMENTS_BUCKET: "made-up-documents-123456789012",
    })
    expect(clean).not.toContain("123456789012")
  })

  it("hides the account of an ARN without any setting", () => {
    expect(redact("Refused arn:aws:iam::123456789012:role/bot.", {})).toBe(
      "Refused arn:aws:iam::[an account was here]:role/bot."
    )
  })

  it("leaves settings that are not secret, and values too short to be one", () => {
    const text = "The bot runs in production with the token abc."
    expect(redact(text, { NODE_ENV: "production", A_TOKEN: "abc" })).toBe(text)
  })

  it("leaves other texts as they are", () => {
    for (const text of [
      "Prices arrive live from Kalshi.",
      "See https://example.com/@ktrader/bot.",
    ])
      expect(redact(text)).toBe(text)
  })
})

/** Runs a process that fails with nothing but `crash.ts` to say so. */
function crashWith(fails: string, stdout: "pipe" | number = "pipe") {
  const crash = new URL("./crash.ts", import.meta.url).href
  return spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "--eval",
      `await import(${JSON.stringify(crash)})
       ${fails}`,
    ],
    {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
      stdio: ["ignore", stdout, "pipe"],
    }
  )
}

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

  it("names no row of the database", () => {
    const said = "Failed query: insert into made_up values ($1)"
    const text = `${said}\nparams: a-made-up-row`
    expect(reasonOf(new Error(text))).toBe(said)
    const { stdout, stderr } = crashWith(
      `throw new Error("around", { cause: new Error(${JSON.stringify(text)}) })`
    )
    expect(stdout + stderr).toContain(said)
    expect(stdout + stderr).not.toContain("a-made-up-row")
  })

  it.each(["throw error", "await Promise.reject(error)"])(
    "ends with one clean line when nothing else can write it: %s",
    (fails) => {
      const { status, stdout, stderr } = crashWith(
        `const error = new Error(${JSON.stringify(SECRETS)})
         ${fails}`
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

  it("says where it crashed, with the code and every error behind it, and no key", () => {
    const { stdout } = crashWith(
      `function placeOfTheFault() {
         const cause = new Error(${JSON.stringify(SECRETS)})
         return Object.assign(new Error("No answer", { cause }), {
           code: "ECONNRESET",
           request: "not for the log",
         })
       }
       throw new AggregateError([placeOfTheFault()])`
    )
    const line = JSON.parse(stdout) as { message: string; detail: string }
    // This error has no words of its own, so it gives its name.
    expect(line.message).toBe("The bot crashed: AggregateError.")
    expect(line.detail).toContain("One of several: Error: No answer")
    expect(line.detail).toContain("at placeOfTheFault")
    expect(line.detail).toContain("Code: ECONNRESET")
    expect(line.detail).toContain("Caused by: Error: Could not reach")
    expect(line.detail).not.toContain("not for the log")
    expect(stdout).not.toMatch(HIDDEN)
  })

  it("still says the reason when the error behind it cannot be read", () => {
    const { stdout } = crashWith(
      `throw new Error("Lost", { cause: Object.create(null) })`
    )
    expect(JSON.parse(stdout)).toMatchObject({
      message: "The bot crashed: Lost.",
      detail: expect.stringContaining(
        "Caused by: Something that cannot be read"
      ) as string,
    })
  })

  it("hides the keys when a thread ends before it can write by itself", () => {
    const workers = new URL("./workers.ts", import.meta.url).href
    // This thread has no `crash.ts`, like one that fails while its code is still loading.
    const thread = `data:text/javascript,${encodeURIComponent(
      `throw new Error(${JSON.stringify(SECRETS)})`
    )}`
    const { status, stdout, stderr } = crashWith(
      `const { workersOf } = await import(${JSON.stringify(workers)})
       const ended = await workersOf(${JSON.stringify(thread)})({})
       process.stdout.write("ended with " + ended)`
    )
    expect(stderr).toContain("Error: Could not reach [an address was here] now")
    expect(stdout + stderr).not.toMatch(HIDDEN)
    expect(stdout).toBe("ended with 1")
    expect(status).toBe(0)
  })

  it("uses the other output when the first takes nothing", () => {
    const readOnly = openSync(devNull, "r")
    try {
      const { status, stderr } = crashWith(`throw new Error("Lost")`, readOnly)
      expect(JSON.parse(stderr)).toMatchObject({
        event: "crashed",
        message: "The bot crashed: Lost.",
      })
      expect(status).toBe(1)
    } finally {
      closeSync(readOnly)
    }
  })
})
