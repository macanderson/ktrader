import { readFileSync } from "node:fs"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { bodyFor, sendLine, unsafeIn } from "./notify"
import type { NotifyOptions } from "./notify"
import { cleanFolders, tempFolder } from "./testing/files"

const T = Date.parse("2027-01-06T06:00:00Z")
const LINE =
  "ktrader recorder 2027-01-05: complete. 192 files for 8 streams, two copies each."
const URL = "https://hooks.slack.com/services/T000/B000/sEcReTtOkEn"

afterEach(cleanFolders)

interface Call {
  url: string
  method: string | undefined
  headers: unknown
  body: unknown
}

function setup(
  answers: (number | Error)[] = [200],
  change: Partial<NotifyOptions> = {}
) {
  const statusDir = join(tempFolder(), "status")
  const calls: Call[] = []
  const slept: number[] = []
  const logs: string[] = []
  const options: NotifyOptions = {
    statusDir,
    url: URL,
    topic: null,
    secrets: ["key-id-0001", URL],
    fetch: (url, init) => {
      calls.push({
        url: typeof url === "string" ? url : "not a plain address",
        method: init?.method,
        headers: init?.headers,
        body: JSON.parse(
          typeof init?.body === "string" ? init.body : "null"
        ) as unknown,
      })
      const answer = answers[calls.length - 1] ?? 200
      return answer instanceof Error
        ? Promise.reject(answer)
        : Promise.resolve(new Response("ok", { status: answer }))
    },
    sleep: (ms) => {
      slept.push(ms)
      return Promise.resolve()
    },
    now: () => T,
    log: (level, message) => logs.push(`${level}: ${message}`),
    ...change,
  }
  const file = (name: string): string =>
    readFileSync(join(statusDir, name), "utf8")
  return { options, calls, slept, logs, file }
}

describe("sending the nightly line", () => {
  it("writes the line to the status file and keeps every night's line in a log", async () => {
    const test = setup([], { url: null })
    expect(await sendLine(LINE, test.options)).toEqual({
      line: LINE,
      posted: null,
    })
    const next = LINE.replace("05", "06")
    await sendLine(next, { ...test.options, now: () => T + 86_400_000 })
    expect(test.file("nightly.txt")).toBe(`${next}\n`)
    expect(test.file("nightly.log")).toBe(
      `2027-01-06T06:00:00.000Z ${LINE}\n2027-01-07T06:00:00.000Z ${next}\n`
    )
    expect(test.calls).toEqual([])
  })

  it("posts it as JSON the way Slack reads it", async () => {
    const test = setup()
    expect(await sendLine(LINE, test.options)).toEqual({
      line: LINE,
      posted: true,
    })
    expect(test.calls).toEqual([
      {
        url: URL,
        method: "POST",
        headers: { "content-type": "application/json" },
        body: { text: LINE },
      },
    ])
  })

  it("posts it the way ntfy reads it when a topic is set", async () => {
    const test = setup([200], { url: "https://ntfy.sh", topic: "my-recorder" })
    await sendLine(LINE, test.options)
    expect(test.calls[0]?.body).toEqual({
      topic: "my-recorder",
      title: "ktrader recorder",
      message: LINE,
    })
    expect(bodyFor("x", null)).toEqual({ text: "x" })
  })

  it("tries again with longer waits when the webhook fails", async () => {
    const test = setup([500, new Error("socket hang up"), 200])
    expect((await sendLine(LINE, test.options)).posted).toBe(true)
    expect(test.calls).toHaveLength(3)
    expect(test.slept).toEqual([2_000, 8_000])
    expect(test.logs).toEqual([])
  })

  it("gives up after three tries, says where the line is, and never names the address", async () => {
    const test = setup([500, 502, new Error(`fetch failed for ${URL}`)])
    expect(await sendLine(LINE, test.options)).toEqual({
      line: LINE,
      posted: false,
    })
    expect(test.calls).toHaveLength(3)
    expect(test.logs).toEqual([
      `warn: The nightly line could not be sent to hooks.slack.com: fetch failed for hooks.slack.com. It is in ${join(test.options.statusDir, "nightly.txt")}. Check RECORDER_NOTIFY_URL.`,
    ])
    expect(test.logs.join(" ")).not.toContain("sEcReTtOkEn")
    expect(test.file("nightly.txt")).toBe(`${LINE}\n`)
  })
})

describe("what the line may never carry", () => {
  it.each([
    ["ktrader recorder: key-id-0001 was refused.", "it holds a secret"],
    [`ktrader recorder: could not post to ${URL}.`, "it holds a secret"],
    [
      "ktrader recorder: KXBTC15M-27JAN051215-15 is missing.",
      "it names a market",
    ],
    [
      "ktrader recorder: KXBTCD-27JAN0517-T64999.99 closed.",
      "it names a market",
    ],
    ["ktrader recorder: Bitcoin was at $64,000.", "it holds a price"],
    ["ktrader recorder: the last trade was 42 cents.", "it holds a price"],
    ["ktrader recorder: 64000 USD at noon.", "it holds a price"],
    [
      "ktrader recorder: coinbase prices are missing.",
      "it names an exchange we never use",
    ],
    [
      "ktrader recorder: missing.\nKXBTC15M: 2 hours.",
      "it is more than one line",
    ],
  ])("refuses %j because %s", (line, why) => {
    expect(unsafeIn(line, ["key-id-0001", URL])).toBe(why)
  })

  it.each([
    LINE,
    "ktrader recorder 2027-01-05: missing. KXBTC15M: 2 hours not recorded (14:00, 15:00). SPOT: no prices from kraken for ETH for 3 min.",
    "ktrader recorder 2027-01-05: missing. KXBTCD: 3 of 240 markets were never recorded.",
  ])("lets %j through", (line) => {
    expect(unsafeIn(line, ["key-id-0001", URL])).toBeNull()
  })

  it("sends a line that says nothing instead, and logs why", async () => {
    const test = setup()
    const sent = await sendLine(
      "ktrader recorder: KXBTC15M-27JAN051215-15 traded at $0.42.",
      test.options
    )
    expect(sent.line).toBe(
      "ktrader recorder: the nightly check ran, but its line could not be sent safely. Read the report next to the day's files."
    )
    expect(test.calls[0]?.body).toEqual({ text: sent.line })
    expect(test.file("nightly.txt")).toBe(`${sent.line}\n`)
    expect(test.logs).toEqual([
      "error: The nightly line was not sent, because it names a market.",
    ])
  })
})
