import { expect, it } from "vitest"

import { openPurse } from "./purse"
import { type ClaudeSaid, fakeAnthropic } from "./testing/anthropic"
import { AT_ANTHROPIC, AT_OPENROUTER } from "./testing/provider"
import { askWeb, knowsWeb, type WebAsked } from "./web"

const SEARCH: WebAsked = { kind: "search", search: "bitcoin price feed" }
const PAGE = "https://example.com/feed"
const READ: WebAsked = { kind: "read", url: PAGE, question: "How fast is it?" }
const signal = new AbortController().signal

const claude = (said: ClaudeSaid, asked: WebAsked) => {
  const there = fakeAnthropic(() => said)
  const connection = { provider: AT_ANTHROPIC, key: "key", fetch: there.fetch }
  return { there, answer: askWeb(connection, asked, signal) }
}
function router(body: object, asked: WebAsked, status = 200) {
  const sent: Record<string, unknown>[] = []
  const answer = askWeb(
    {
      provider: AT_OPENROUTER,
      key: "key",
      fetch: (_, init) => {
        sent.push(JSON.parse(init?.body as string) as Record<string, unknown>)
        return Promise.resolve(Response.json(body, { status }))
      },
    },
    asked,
    signal
  )
  return { sent, answer }
}

it("knows who can search", () => {
  expect(knowsWeb(AT_ANTHROPIC)).toBe(true)
  expect(knowsWeb(AT_OPENROUTER)).toBe(true)
  for (const api of ["anthropic", "openai"] as const)
    expect(knowsWeb({ api, endpoint: "https://api.example.com/v1" })).toBe(
      false
    )
})

it("searches once through Anthropic and adds the price of the search", async () => {
  const { there, answer } = claude(
    {
      brought: [
        {
          type: "web_search_tool_result",
          tool_use_id: "srvtoolu_1",
          content: [{ type: "web_search_result", title: "Feed", url: PAGE }],
        },
      ],
      searches: 1,
      text: "It is fast.",
    },
    SEARCH
  )
  const found = await answer
  expect(found).toMatchObject({
    text: "It is fast.",
    sources: [{ title: "Feed", url: PAGE }],
    feesUsd: 0.01,
  })
  expect(there.asked[0]?.tools).toEqual([
    { type: "web_search_20250305", name: "web_search", max_uses: 1 },
  ])
  const purse = openPurse(1)
  purse.pay({ model: AT_ANTHROPIC.model, ...found })
  expect(purse.costUsd).toBeCloseTo((found.costUsd ?? 0) + 0.01, 10)
  expect(purse.spentUsd).toBe(purse.costUsd)
})

it("reads a page through Anthropic", async () => {
  const { there, answer } = claude(
    {
      brought: [
        {
          type: "web_fetch_tool_result",
          tool_use_id: "srvtoolu_1",
          content: {
            type: "web_fetch_result",
            url: PAGE,
            content: { type: "document", title: "Feed" },
          },
        },
      ],
      text: "Ten a second.",
    },
    READ
  )
  expect(await answer).toMatchObject({
    sources: [{ title: "Feed", url: PAGE }],
    feesUsd: 0,
  })
  expect(there.asked[0]?.tools).toMatchObject([
    { type: "web_fetch_20250910", max_uses: 1, max_content_tokens: 20_000 },
  ])
})

it("says why Anthropic could not read a page", async () => {
  const { answer } = claude(
    {
      brought: [
        {
          type: "web_fetch_tool_result",
          tool_use_id: "srvtoolu_1",
          content: {
            type: "web_fetch_tool_result_error",
            error_code: "url_not_accessible",
          },
        },
      ],
      text: "I could not.",
    },
    READ
  )
  await expect(answer).rejects.toMatchObject({
    kind: "unfit",
    message: "The web did not answer: url not accessible.",
  })
})

it("searches through OpenRouter, whose sum has the search in it", async () => {
  const { sent, answer } = router(
    {
      choices: [
        {
          message: {
            content: "It is fast.",
            annotations: [
              {
                type: "url_citation",
                url_citation: { title: "Feed", url: PAGE },
              },
            ],
          },
        },
      ],
      usage: { cost: 0.02, prompt_tokens: 9, completion_tokens: 3 },
    },
    SEARCH
  )
  expect(await answer).toMatchObject({
    sources: [{ title: "Feed", url: PAGE }],
    costUsd: 0.02,
    feesUsd: 0,
  })
  expect(sent[0]).toMatchObject({
    provider: { data_collection: "deny" },
    tools: [
      {
        type: "openrouter:web_search",
        parameters: { engine: "exa", max_uses: 1 },
      },
    ],
  })
})

it("takes no answer about a page that OpenRouter never read", async () => {
  const choices = [{ message: { content: "It is surely fast." } }]
  const usage = { cost: 0.01 }
  await expect(router({ choices, usage }, READ).answer).rejects.toMatchObject({
    kind: "unfit",
    cost: 0.01,
  })
  const read = { ...usage, server_tool_use_details: { tool_calls_executed: 1 } }
  expect((await router({ choices, usage: read }, READ).answer).sources).toEqual(
    [{ title: PAGE, url: PAGE }]
  )
})

it("says when a key is used up", async () => {
  await expect(
    router({ error: { message: "No credit." } }, SEARCH, 402).answer
  ).rejects.toMatchObject({ kind: "key", cost: 0 })
})
