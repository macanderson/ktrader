import { execFile } from "node:child_process"
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"

import { describe, expect, it } from "vitest"

import { inputFrom, type Schema } from "./flags"
import { EXIT, run } from "./run"
import type { Sent } from "./send"

const LIST = {
  capabilities: [
    {
      name: "bot_start",
      title: "Start the bot",
      description: "Starts it.",
      input: {
        type: "object",
        properties: {
          bot: { type: "string", enum: ["real", "paper"] },
          minutes: { anyOf: [{ type: "integer" }, { type: "null" }] },
        },
        required: ["bot"],
      },
    },
    {
      name: "sample_with_a_long_name",
      title: "Do nothing",
      description: "Does nothing.",
      input: { type: "object", properties: {} },
    },
    {
      name: "news_read",
      title: "Read news",
      description: "Reads it.",
      input: { type: "object", properties: {} },
    },
  ],
}
const SETTINGS = { KTRADER_URL: "https://ktrader.test", KTRADER_TOKEN: "token" }

/** No file of a token lies there. */
const NO_HOME = path.join(tmpdir(), "ktrader-no-home")

async function type(
  words: string[],
  answers: Record<string, [number, unknown]> = {},
  env: Record<string, string> = SETTINGS,
  { home = NO_HOME, isTerminal = false, input = "" } = {}
) {
  const asked: { path: string; init: Sent }[] = []
  const out: string[] = []
  const err: string[] = []
  const code = await run(words, {
    env,
    home,
    isTerminal,
    read: () => Promise.resolve(input),
    send: ({ pathname }, init) => {
      asked.push({ path: pathname, init })
      const [status, body] = answers[pathname] ?? [200, LIST]
      return Promise.resolve(Response.json(body, { status }))
    },
    out: (text) => out.push(text),
    err: (text) => err.push(text),
  })
  return { code, asked, out: out.join("\n"), err: err.join("\n") }
}

describe("ktrader", () => {
  it("prints what a reading command answers", async () => {
    const { code, out } = await type(["news-read"], {
      "/api/capabilities/news_read": [200, { kind: "done", value: { a: 1 } }],
    })
    expect(code).toBe(EXIT.done)
    expect(JSON.parse(out)).toEqual({ a: 1 })
  })

  it("takes the whole input from the standard input, for one that is too long for a word", async () => {
    const given = async (input: string) =>
      type(["bot-start", "--json", "-"], {}, SETTINGS, { input })
    const { asked, code } = await given('{"bot":"paper","minutes":5}')
    expect(code).toBe(EXIT.done)
    expect(JSON.parse(String(asked.at(-1)?.init.body))).toEqual({
      ...{ bot: "paper", minutes: 5 },
    })
    expect(await given("")).toMatchObject({ code: EXIT.usage })
  })

  it("makes a change at once, and prints what was done", async () => {
    const { code, asked, out } = await type(
      ["bot_start", "--bot", "real", "--minutes", "none"],
      {
        "/api/capabilities/bot_start": [
          200,
          { kind: "done", value: { done: "Started the bot." } },
        ],
      }
    )
    expect(code).toBe(EXIT.done)
    expect(JSON.parse(out)).toEqual({ done: "Started the bot." })
    const [, sent] = asked
    expect(JSON.parse(sent?.init.body as string)).toEqual({
      bot: "real",
      minutes: null,
    })
    expect(sent?.init.headers).toMatchObject({ "X-Ktrader-Client": "cli" })
  })

  it("says which agent it is, and nothing when nobody named it", async () => {
    const named = async (env: Record<string, string>) => {
      const { asked } = await type(
        ["news_read"],
        { "/api/capabilities/news_read": [200, {}] },
        { ...SETTINGS, ...env }
      )
      return new Headers(asked.at(-1)?.init.headers).get("X-Ktrader-Agent")
    }
    const CLAUDE_CODE_REMOTE_SESSION_ID = "session-1"
    expect(await named({})).toBeNull()
    expect(await named({ CLAUDE_CODE_REMOTE_SESSION_ID })).toBe("session-1")
    expect(
      await named({
        KTRADER_AGENT: "Nachtwäche\n",
        CLAUDE_CODE_REMOTE_SESSION_ID,
      })
    ).toBe("Nachtwche")
  })

  it("says it in words to a person, and as JSON to a program", async () => {
    const answers: Record<string, [number, unknown]> = {
      "/api/capabilities/news_read": [
        200,
        { kind: "done", value: { profitDollars: 1.5 } },
      ],
    }
    const print = (words: string[], isTerminal: boolean) =>
      type(["news_read", ...words], answers, SETTINGS, { isTerminal })
    expect((await print([], true)).out).toBe("Profit: $1.50")
    expect(JSON.parse((await print([], false)).out)).toEqual({
      profitDollars: 1.5,
    })
    expect((await print(["--output", "words"], false)).out).toBe(
      "Profit: $1.50"
    )
    const { out, asked } = await print(["--output=json"], true)
    expect(JSON.parse(out)).toEqual({ profitDollars: 1.5 })
    // It is about the printing alone, and no part of what the server is asked.
    expect(asked[1]?.init.body).toBe("{}")
    const wrong = await print(["--output", "xml"], true)
    expect([wrong.code, wrong.asked.length]).toEqual([EXIT.usage, 1])
  })

  it("has no command for an approval", async () => {
    for (const word of ["approve", "yes", "approvals"])
      expect((await type([word])).code).toBe(EXIT.usage)
  })

  it("lists what there is, and what one takes", async () => {
    expect((await type(["help"])).out).toMatch(/bot_start +Start the bot$/m)
    // The longest name too is set apart from what it does.
    expect((await type(["help"])).out).toMatch(
      /sample_with_a_long_name {2}Do nothing$/m
    )
    const { out } = await type(["help", "bot_start"])
    expect(out).toContain("--bot  real | paper  (needed)")
    expect(out).toContain("--minutes  integer or none")
  })

  it("passes on why the server refused", async () => {
    const { code, err } = await type(["news_read"], {
      "/api/capabilities/news_read": [
        503,
        { reason: "no_storage", error: "No storage." },
      ],
    })
    expect([code, err]).toEqual([EXIT.failed, "No storage. (no_storage)"])
    // Only a word for a program is one.
    const { err: other } = await type(["news_read"], {
      "/api/capabilities/news_read": [
        403,
        { code: "not_yours", reason: "It is not yours.", error: "No." },
      ],
    })
    expect(other).toBe("No. (not_yours)")
  })

  it("says to look first when the server was cut off, and only then", async () => {
    const at = "/api/capabilities/news_read"
    const cutOff = await type(["news_read"], { [at]: [504, {}] })
    expect(cutOff.code).toBe(EXIT.failed)
    expect(cutOff.err).toMatch(/Look before you give it again/)
    const { err } = await type(["news_read"], {
      "/api/capabilities": [504, {}],
    })
    expect(err).toBe("ktrader.test answered with 504.")
  })

  it("sends the token nowhere without https", async () => {
    const { code, asked } = await type(
      ["news_read"],
      {},
      { ...SETTINGS, KTRADER_URL: "http://ktrader.test" }
    )
    expect(code).toBe(EXIT.failed)
    expect(asked).toEqual([])
  })

  it("sends no token of its own when it has none, and says how to set one up", async () => {
    const { code, asked, err } = await type(
      ["news_read"],
      { "/api/capabilities": [401, { error: "Sign in." }] },
      {}
    )
    expect(asked[0]?.init.headers).not.toHaveProperty("Authorization")
    expect(code).toBe(EXIT.failed)
    expect(err).toContain("network\nsecret")
  })

  it("says so when Vercel's own login stands before the site, and takes its secret", async () => {
    const { code, asked, err } = await type(
      ["news_read"],
      { "/api/capabilities": [401, { protection: {}, message: "Protected" }] },
      { ...SETTINGS, VERCEL_AUTOMATION_BYPASS_SECRET: "bypass" }
    )
    expect(code).toBe(EXIT.failed)
    expect(err).toContain("Protection Bypass for Automation")
    expect(asked[0]?.init.headers).toMatchObject({
      Authorization: "Bearer token",
      "x-vercel-protection-bypass": "bypass",
    })
  })

  it("starts from a fresh checkout, with nothing installed", async () => {
    const folder = await mkdtemp(path.join(tmpdir(), "ktrader-cli-"))
    try {
      for (const part of ["bin", "src"])
        await cp(
          path.join(import.meta.dirname, "..", part),
          path.join(folder, part),
          {
            recursive: true,
          }
        )
      await writeFile(path.join(folder, "package.json"), '{"type":"module"}')
      for (const proxy of [{}, { HTTPS_PROXY: "http://127.0.0.1:1" }]) {
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [path.join(folder, "bin", "ktrader.mjs"), "--help"],
          { env: proxy }
        )
        expect(stdout).toContain("ktrader <command>")
      }
    } finally {
      await rm(folder, { recursive: true })
    }
  })
})

describe("the flags", () => {
  const schema: Schema = {
    properties: {
      ticker: { type: "string" },
      maxTradeDollars: { type: "number" },
      limits: { type: "object" },
      sells: { type: "boolean" },
      strategy: { type: "string" },
      check: { anyOf: [{ type: "boolean" }, { type: "string", const: "all" }] },
    },
  }

  it("become the input that the schema describes", () => {
    expect(
      inputFrom(
        [
          "--ticker",
          "123",
          "--max-trade-dollars=2.5",
          "--limits",
          '{"a":1}',
          "--sells",
          "--strategy=version:a=b",
        ],
        schema
      )
    ).toEqual({
      ticker: "123",
      maxTradeDollars: 2.5,
      limits: { a: 1 },
      sells: true,
      strategy: "version:a=b",
    })
    expect(inputFrom(["--sells", "false"], schema)).toEqual({ sells: false })
    expect(inputFrom(["--json", '{"ticker":"A"}'], schema)).toEqual({
      ticker: "A",
    })
  })

  it.each([
    [["--check", "all"], { check: "all" }],
    [["--check=all"], { check: "all" }],
    [["--check", "true"], { check: true }],
    [["--check=false"], { check: false }],
    [["--check"], { check: true }],
    [["--check", "--sells"], { check: true, sells: true }],
    [["--strategy", "true"], { strategy: "true" }],
  ])("read %j where a switch also takes a word", (words, input) => {
    expect(inputFrom(words, schema)).toEqual(input)
  })

  it("say what is wrong with them", () => {
    expect(() => inputFrom(["--limits", "x"], schema)).toThrow(/JSON/)
    expect(() => inputFrom(["--nothing", "x"], schema)).toThrow(/--ticker/)
    expect(() => inputFrom(["--ticker"], schema)).toThrow(/needs a value/)
  })
})
