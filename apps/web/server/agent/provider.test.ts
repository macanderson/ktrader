import { fakeAnthropic } from "@ktrader/agent/testing/anthropic"
import { fakeOpenAi } from "@ktrader/agent/testing/openai"
import { beforeEach, describe, expect, it } from "vitest"

import { OWNER, type TestTools, testTools } from "../testing/tools"
import { invokeWithWhy as invoke } from "../testing/invoke"

import type { ProviderId } from "../../lib/agent/provider"
import {
  connectAgent,
  type ProviderTools,
  readAgent,
  saveProvider,
  type Saving,
  showAgent,
  testAgent,
} from "./provider"

// Made up for these tests. They open nothing.
const KEY = "sk-ant-made-up-0123456789"
const OTHER_KEY = "sk-other-made-up-0123456789"
const LOCK = { OWNER_ACCESS_KEY: "a-made-up-access-key-of-32-letters" }

const yes = { supported: true }
const claude = (id: string, created_at: string) => ({
  type: "model",
  id,
  display_name: id,
  created_at,
  capabilities: {
    effort: { ...yes, low: yes, medium: yes, high: yes, xhigh: null, max: yes },
    thinking: { types: { adaptive: yes } },
  },
})
const anthropic = () =>
  fakeAnthropic(
    () => ({ text: "ready" }),
    [
      claude("claude-opus-5-6", "2026-11-01T00:00:00Z"),
      claude("claude-opus-9", "2026-12-20T00:00:00Z"),
      claude("claude-haiku-5-5", "2026-10-01T00:00:00Z"),
    ]
  )

let tools: TestTools
/** The list of models is kept by key, so each test has its own. */
let key: string
let count = 0
beforeEach(() => {
  tools = testTools()
  key = `${KEY}-${++count}`
})
const withEnv = (
  env: Record<string, string>,
  fetch: typeof globalThis.fetch = anthropic().fetch
): ProviderTools => ({
  store: tools.store,
  now: tools.now,
  env: { ...LOCK, ...env },
  viewer: OWNER,
  fetch,
})

const saving = (id: ProviderId, over: Partial<Saving> = {}): Saving => ({
  id,
  api: "openai",
  endpoint: "https://api.example.com/v1",
  model: "newest:opus",
  effort: "medium",
  key,
  ...over,
})
async function connected(...asked: Parameters<typeof connectAgent>) {
  const answer = await connectAgent(...asked)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}
/** Everything that is in storage, as text. */
async function stored(): Promise<string> {
  const found = await tools.store.read("agent/owner/provider.json")
  return new TextDecoder().decode(found?.body)
}

describe("until something is saved", () => {
  it("takes the newest Opus at medium effort from Anthropic", async () => {
    expect(await connected(withEnv({ ANTHROPIC_API_KEY: key }))).toMatchObject({
      provider: {
        api: "anthropic",
        endpoint: "https://api.anthropic.com",
        model: "claude-opus-9",
        effort: "medium",
      },
      key,
      thinks: true,
    })
  })

  it("prefers Anthropic, and takes OpenRouter when only that has a key", async () => {
    const both = { ANTHROPIC_API_KEY: key, OPENROUTER_API_KEY: OTHER_KEY }
    expect((await readAgent(withEnv(both))).used).toBe("anthropic")
    expect(
      await connected(withEnv({ OPENROUTER_API_KEY: OTHER_KEY }))
    ).toMatchObject({
      provider: {
        endpoint: "https://openrouter.ai/api/v1",
        model: "~anthropic/claude-opus-latest",
        effort: "medium",
      },
      key: OTHER_KEY,
    })
  })

  it("says where to enter a key when there is none", async () => {
    expect(await connectAgent(withEnv({}))).toMatchObject({
      ok: false,
      refusal: { error: expect.stringContaining("settings") as string },
    })
  })
})

describe("a key that was entered in the app", () => {
  it("is used before the server's own, and is neither stored in the open nor shown", async () => {
    const at = withEnv({ ANTHROPIC_API_KEY: OTHER_KEY })
    expect(await saveProvider(at, saving("anthropic"))).toMatchObject({
      ok: true,
    })
    expect((await connected(at)).key).toBe(key)
    expect(await stored()).not.toContain(key)
    const shown = await showAgent(at)
    expect(shown.providers.anthropic.key).toEqual({
      state: "saved",
      savedTs: tools.now(),
    })
    expect(JSON.stringify(shown)).not.toContain("made-up")
  })

  it("stays when something else is changed, and when another provider answers for a while", async () => {
    const at = withEnv({})
    const router = saving("openrouter", { key: OTHER_KEY, model: "maker/one" })
    await saveProvider(at, saving("anthropic"))
    await saveProvider(at, router)
    expect(await connected(at)).toMatchObject({
      key: OTHER_KEY,
      provider: { model: "maker/one" },
    })
    await saveProvider(
      at,
      saving("anthropic", { key: undefined, effort: "high" })
    )
    expect(await connected(at)).toMatchObject({
      key,
      provider: { effort: "high" },
    })
  })

  it("goes when it is removed, and the server's own is used again", async () => {
    await saveProvider(withEnv({}), saving("anthropic"))
    await saveProvider(withEnv({}), saving("anthropic", { key: null }))
    expect(await connectAgent(withEnv({}))).toMatchObject({ ok: false })
    expect(
      (await connected(withEnv({ ANTHROPIC_API_KEY: OTHER_KEY }))).key
    ).toBe(OTHER_KEY)
  })

  it("goes without a change of who answers", async () => {
    await saveProvider(withEnv({}), saving("openrouter"))
    await saveProvider(withEnv({}), saving("anthropic"))
    await saveProvider(withEnv({}), saving("openrouter", { key: null }))
    expect((await connected(withEnv({}))).provider.api).toBe("anthropic")
  })

  it("has to be entered again after the secret of the server has changed", async () => {
    await saveProvider(withEnv({}), saving("anthropic"))
    const later = withEnv({ OWNER_ACCESS_KEY: "another-made-up-access-key" })
    expect((await showAgent(later)).providers.anthropic.key.state).toBe(
      "unreadable"
    )
    expect(await connectAgent(later)).toMatchObject({
      refusal: { error: expect.stringContaining("Enter it again") as string },
    })
    expect(
      await saveProvider(later, saving("anthropic", { key: undefined }))
    ).toMatchObject({ refusal: { reason: "no_key" } })
  })

  it("is not saved without a secret to lock it with", async () => {
    const at = { ...withEnv({}), env: {} }
    expect(await saveProvider(at, saving("anthropic"))).toMatchObject({
      refusal: { reason: "no_lock" },
    })
    expect(await stored()).toBe("")
  })
})

describe("another provider", () => {
  const other = (over: Partial<Saving> = {}) =>
    saving("other", { model: "maker-large", ...over })

  it("is asked at its own address, for its one model and with its own effort", async () => {
    const at = withEnv({})
    await saveProvider(
      at,
      other({ endpoint: "https://api.example.com/v1/chat/completions" })
    )
    // A choice for one message counts at Anthropic alone.
    const choice = { model: "claude-haiku-5-5", effort: "max" } as const
    expect((await connected(at, choice)).provider).toEqual({
      api: "openai",
      endpoint: "https://api.example.com/v1",
      model: "maker-large",
      effort: "medium",
    })
  })

  it("keeps its key for another path, and never sends it to another server", async () => {
    const at = withEnv({})
    await saveProvider(at, other())
    const moved = (endpoint: string) =>
      saveProvider(at, other({ key: undefined, endpoint }))
    expect(await moved("https://api.example.com/v2")).toMatchObject({
      ok: true,
    })
    expect(await moved("https://api.elsewhere.example/v2")).toMatchObject({
      refusal: { reason: "no_key" },
    })
    expect((await connected(at)).provider.endpoint).toBe(
      "https://api.example.com/v2"
    )
  })

  it.each([
    ["bad_endpoint", { endpoint: "http://api.example.com" }],
    ["bad_model", { model: "a model" }],
    ["bad_model", { model: " " }],
    ["bad_key", { key: "short" }],
    ["bad_key", { key: "two words in one key" }],
    ["no_key", { key: undefined }],
  ])("refuses with %s: %j", async (reason, over) => {
    expect(await saveProvider(withEnv({}), other(over))).toMatchObject({
      ok: false,
      refusal: { reason },
    })
    expect(await stored()).toBe("")
  })

  it("does not change where Anthropic and OpenRouter are", async () => {
    const at = withEnv({})
    await saveProvider(at, saving("anthropic"))
    expect((await connected(at)).provider).toMatchObject({
      api: "anthropic",
      endpoint: "https://api.anthropic.com",
    })
  })
})

describe("Anthropic's models", () => {
  it("can be picked for one message, with an effort that the model knows", async () => {
    const at = withEnv({ ANTHROPIC_API_KEY: key })
    const choice = { model: "claude-haiku-5-5", effort: "xhigh" } as const
    expect((await connected(at, choice)).provider).toMatchObject({
      model: "claude-haiku-5-5",
      effort: "high",
    })
  })

  it("are asked for once an hour", async () => {
    const { fetch, sent } = anthropic()
    const at = withEnv({ ANTHROPIC_API_KEY: key }, fetch)
    await showAgent(at)
    expect((await showAgent(at)).isLive).toBe(true)
    expect(sent).toHaveLength(1)
    tools.clock.now += 61 * 60_000
    await showAgent(at)
    expect(sent).toHaveLength(2)
  })

  it("come from the short list while Anthropic does not answer, and are asked for again soon", async () => {
    const at = withEnv({ ANTHROPIC_API_KEY: key }, () =>
      Promise.reject(new Error("down"))
    )
    const shown = await showAgent(at)
    expect(shown.isLive).toBe(false)
    expect(shown.claudes.map(({ id }) => id)).toContain("claude-opus-5-6")
    tools.clock.now += 61_000
    expect((await showAgent({ ...at, fetch: anthropic().fetch })).isLive).toBe(
      true
    )
  })
})

describe("the test of the connection", () => {
  it("says that the model answered", async () => {
    const at = withEnv({ ANTHROPIC_API_KEY: key })
    expect(await testAgent(at)).toEqual({
      ok: true,
      value: { works: true, text: "It works. claude-opus-9 answered." },
    })
  })

  it("says what the provider has against it, without the key", async () => {
    const { fetch } = fakeOpenAi(() => ({
      status: 401,
      message: `No such key: ${OTHER_KEY}`,
    }))
    const at = withEnv({ OPENROUTER_API_KEY: OTHER_KEY }, fetch)
    const answer = await testAgent(at)
    expect(answer).toMatchObject({ ok: true, value: { works: false } })
    expect(JSON.stringify(answer)).toContain("OpenRouter refused the key")
    expect(JSON.stringify(answer)).not.toContain(OTHER_KEY)
  })
})

it("does not break on a document that cannot be read", async () => {
  await tools.store.write(
    "agent/owner/provider.json",
    new TextEncoder().encode('{"version":2}')
  )
  const at = withEnv({})
  expect((await readAgent(at)).used).toBe("anthropic")
  expect(await saveProvider(at, saving("anthropic"))).toMatchObject({
    ok: true,
  })
})

describe("the agent itself", () => {
  const asker = () => ({
    viewer: OWNER,
    tools: { ...tools, env: { ...LOCK, OPENROUTER_API_KEY: OTHER_KEY } },
    via: "app" as const,
    conversation: "talk",
  })

  it("can read which model answers, and gets no key", async () => {
    const answer = await invoke("agent_settings_read", {}, asker())
    expect(answer).toMatchObject({
      ok: true,
      value: {
        value: {
          used: "openrouter",
          providers: { openrouter: { key: "environment" } },
          lacks: ["STELLA_URL", "STELLA_TOKEN"],
        },
      },
    })
    expect(JSON.stringify(answer)).not.toContain(OTHER_KEY)
  })

  it("can change the model and the effort, and it is written down", async () => {
    const input = { model: "maker/two", effort: null }
    const answer = await invoke("agent_settings_save", input, asker())
    expect(answer).toMatchObject({
      ok: true,
      value: { approval: { state: "done" } },
    })
    expect(
      (await connected({ ...asker().tools, viewer: OWNER })).provider
    ).toMatchObject({ model: "maker/two", effort: null })
  })

  it("cannot move to a provider without a key", async () => {
    expect(
      await invoke("agent_settings_save", { provider: "anthropic" }, asker())
    ).toMatchObject({ ok: false, refusal: { reason: "no_key" } })
  })
})
