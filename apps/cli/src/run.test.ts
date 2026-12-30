import { execFile } from "node:child_process"
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { promisify } from "node:util"

import { describe, expect, it } from "vitest"

import { inputFrom, type Schema } from "./flags"
import { EXIT, run } from "./run"

const LIST = {
  capabilities: [
    {
      name: "bot_start",
      title: "Start the bot",
      description: "Starts it.",
      asksFirst: true,
      input: {
        type: "object",
        properties: {
          side: { type: "string", enum: ["real", "paper"] },
          minutes: { anyOf: [{ type: "integer" }, { type: "null" }] },
        },
        required: ["side"],
      },
    },
    {
      name: "news_read",
      title: "Read news",
      description: "Reads it.",
      asksFirst: false,
      input: { type: "object", properties: {} },
    },
  ],
}
const SETTINGS = { KTRADER_URL: "https://ktrader.test", KTRADER_TOKEN: "token" }

async function type(
  words: string[],
  answers: Record<string, [number, unknown]> = {},
  env: Record<string, string> = SETTINGS
) {
  const asked: { path: string; init: RequestInit }[] = []
  const out: string[] = []
  const err: string[] = []
  const code = await run(words, {
    env,
    fetch: (url, init) => {
      const { pathname } = new URL(url as URL)
      asked.push({ path: pathname, init: init ?? {} })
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

  it("says so when a change only waits for a yes", async () => {
    const { code, asked, err } = await type(
      ["bot_start", "--side", "real", "--minutes", "none"],
      {
        "/api/capabilities/bot_start": [
          200,
          { kind: "asked", approval: { state: "waiting" } },
        ],
      }
    )
    expect(code).toBe(EXIT.asked)
    expect(err).toContain("Nothing has happened yet")
    const [, sent] = asked
    expect(JSON.parse(sent?.init.body as string)).toEqual({
      side: "real",
      minutes: null,
    })
    expect(sent?.init.headers).toMatchObject({ "X-Ktrader-Client": "cli" })
  })

  it("has no command that approves", async () => {
    for (const word of ["approve", "yes", "approvals"])
      expect((await type([word])).code).toBe(EXIT.usage)
  })

  it("lists what there is, and what one takes", async () => {
    expect((await type(["help"])).out).toMatch(/bot_start +Start the bot \*/)
    const { out } = await type(["help", "bot_start"])
    expect(out).toContain("--side  real | paper  (needed)")
    expect(out).toContain("--minutes  integer or none")
  })

  it("passes on why the server refused", async () => {
    const { code, err } = await type(["news_read"], {
      "/api/capabilities/news_read": [503, { error: "No storage." }],
    })
    expect([code, err]).toEqual([EXIT.failed, "No storage."])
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

  it("say what is wrong with them", () => {
    expect(() => inputFrom(["--limits", "x"], schema)).toThrow(/JSON/)
    expect(() => inputFrom(["--nothing", "x"], schema)).toThrow(/--ticker/)
    expect(() => inputFrom(["--ticker"], schema)).toThrow(/needs a value/)
  })
})
