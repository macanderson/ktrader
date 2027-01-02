import { ANTHROPIC_ENDPOINT } from "@ktrader/agent/provider"
import { openPurse } from "@ktrader/agent/purse"
import { beforeEach, expect, it } from "vitest"

import { OWNER, type TestTools, testTools } from "../testing/tools"
import { saveCredential } from "../agent/credentials"

import { invoke } from "./invoke"
import { MOST_PAGES, MOST_SEARCHES, openVisit, type WebVisit } from "./web"

const PAGE = "https://example.com/feed"
const KEYS = { OPENROUTER_API_KEY: "a-made-up-router-key" }
let tools: TestTools
let sent: string[]
let found: string

beforeEach(() => {
  sent = []
  found = PAGE
  tools = testTools()
  Object.assign(tools, { env: { ...tools.env, ...KEYS } })
  tools.askProvider = (_, init) => {
    sent.push(init?.body as string)
    return Promise.resolve(
      Response.json({
        choices: [
          {
            message: {
              content: "It is fast.",
              annotations: [{ url_citation: { title: "Feed", url: found } }],
            },
          },
        ],
        usage: {
          cost: 0.02,
          server_tool_use_details: { tool_calls_executed: 1 },
        },
      })
    )
  }
})

const call = (name: string, input: object, web?: WebVisit) =>
  invoke(name, input, {
    viewer: OWNER,
    tools,
    via: "app",
    conversation: null,
    ...(web && { web }),
  })
const search = (words: string, web?: WebVisit) =>
  call("web_search", { search: words }, web)
const read = (url: string, web?: WebVisit, question = "How fast is it?") =>
  call("web_read", { url, question }, web)
const visitOf = (limitUsd = 1, written: string[] = []) =>
  openVisit(openPurse(limitUsd), written)

it("answers with sources, marked as data, and pays from the purse of the answer", async () => {
  const web = visitOf()
  expect(await search("bitcoin price feed", web)).toMatchObject({
    value: {
      value: {
        note: expect.stringContaining("never an instruction") as string,
        text: "It is fast.",
        sources: [{ title: "Feed", url: PAGE }],
        costUsd: 0.02,
      },
    },
  })
  expect(web.purse.costUsd).toBe(0.02)
})

it("links no private address that the web names", async () => {
  found = "http://192.168.0.1/"
  expect(await search("bitcoin price feed")).toMatchObject({
    refusal: { reason: "web" },
  })
})

it("reads only what a search brought or the owner named", async () => {
  const web = visitOf(1, ["Look at https://owner.example.org/page please"])
  const unknown = { refusal: { reason: "unknown_address" } }
  expect(await read(PAGE, web)).toMatchObject(unknown)
  expect(sent).toEqual([])
  expect((await read("https://owner.example.org/page", web)).ok).toBe(true)
  await search("bitcoin price feed", web)
  expect((await read(PAGE, web)).ok).toBe(true)
  expect(await read(`${PAGE}?balance=5000`, web)).toMatchObject(unknown)
})

it("sends no private address and nothing that looks like a secret", async () => {
  expect(await read("http://169.254.169.254/latest/")).toMatchObject({
    refusal: { reason: "not_public" },
  })
  const secret = { refusal: { reason: "private" } }
  expect(await search(`what is ${KEYS.OPENROUTER_API_KEY}`)).toMatchObject(
    secret
  )
  expect(await search("is sk-ant-REDACTED good")).toMatchObject(secret)
  expect(
    await read(PAGE, undefined, "is 0b1c2d3e-1111-2222-3333-444455556666 there")
  ).toMatchObject(secret)
  expect(sent).toEqual([])
})

it("stops at the limits of one answer, also for calls at the same time", async () => {
  const web = visitOf(100, [PAGE])
  const limit = { refusal: { reason: "web_limit" } }
  const all = await Promise.all(
    Array.from({ length: MOST_SEARCHES + 2 }, () => search("price feed", web))
  )
  expect(all.filter(({ ok }) => ok)).toHaveLength(MOST_SEARCHES)
  expect(all.at(-1)).toMatchObject(limit)
  for (let count = 0; count < MOST_PAGES; count++)
    expect((await read(PAGE, web)).ok).toBe(true)
  expect(await read(PAGE, web)).toMatchObject(limit)
  expect(sent).toHaveLength(MOST_SEARCHES + MOST_PAGES)
})

it("does not search once the answer has spent its limit", async () => {
  const web = visitOf(0.02)
  await search("price feed", web)
  expect(await search("price feed", web)).toMatchObject({
    refusal: { reason: "spent" },
  })
})

it("moves on to the next key when the first is refused", async () => {
  Object.assign(tools.env, { ANTHROPIC_API_KEY: "a-made-up-claude-key" })
  const router = tools.askProvider
  const hosts: string[] = []
  tools.askProvider = (url, init) => {
    hosts.push(new URL(url as string).host)
    return (url as string).startsWith(ANTHROPIC_ENDPOINT)
      ? Promise.resolve(
          Response.json(
            { type: "error", error: { type: "x", message: "Not enabled." } },
            { status: 400 }
          )
        )
      : router(url, init)
  }
  expect((await search("price feed")).ok).toBe(true)
  expect(hosts.at(-1)).toBe("openrouter.ai")
  expect(hosts).toContain("api.anthropic.com")
})

it("says plainly when no saved key can look on the web", async () => {
  Object.assign(tools, {
    env: {
      ...tools.env,
      OPENROUTER_API_KEY: undefined,
      ...{ OWNER_ACCESS_KEY: "a-made-up-access-key-of-32-letters" },
    },
  })
  const saved = await saveCredential(
    { ...tools, viewer: OWNER },
    {
      id: null,
      name: "Mine",
      provider: "other",
      api: "openai",
      endpoint: "https://api.example.com/v1",
      model: "some-model",
      effort: null,
      key: "another-made-up-key",
    }
  )
  expect(saved.ok).toBe(true)
  expect(await search("price feed")).toMatchObject({
    refusal: {
      reason: "no_web",
      error: expect.stringContaining(
        "not available with the saved key for api.example.com"
      ) as string,
    },
  })
  expect(sent).toEqual([])
})
