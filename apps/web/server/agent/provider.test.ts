import { fakeAnthropic } from "@ktrader/agent/testing/anthropic"
import { fakeOpenAi } from "@ktrader/agent/testing/openai"
import { beforeEach, describe, expect, it } from "vitest"

import { OWNER, type TestTools, testTools } from "../testing/tools"
import { invokeWithWhy as invoke } from "../testing/invoke"

import type { ProviderId } from "../../lib/agent/provider"
import {
  connectAgent,
  askersOf,
  modelForCoding,
  type ProviderTools,
  showAgent,
  testCredential,
} from "./provider"
import {
  orderCredentials,
  readCredentials,
  removeCredential,
  saveCredential,
  type Saving,
} from "./credentials"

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

const saving = (provider: ProviderId, over: Partial<Saving> = {}): Saving => ({
  id: null,
  name: "",
  provider,
  api: "openai",
  endpoint: "https://api.example.com/v1",
  model: "newest:opus",
  effort: "medium",
  key,
  ...over,
})
/** Adds a key and gives its id. */
async function add(
  at: ProviderTools,
  provider: ProviderId,
  over: Partial<Saving> = {}
): Promise<string> {
  const answer = await saveCredential(at, saving(provider, over))
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}
async function connected(...asked: Parameters<typeof connectAgent>) {
  const answer = await connectAgent(...asked)
  if (!answer.ok) throw new Error(answer.refusal.error)
  return answer.value
}
/** Everything about keys that is in storage, as text. */
async function stored(): Promise<string> {
  const names = ["credentials", "provider", "refusals"]
  const found = await Promise.all(
    names.map((name) => tools.store.read(`agent/owner/${name}.json`))
  )
  return found.map((one) => new TextDecoder().decode(one?.body)).join("")
}
const keysOf = async (at: ProviderTools): Promise<string[]> =>
  (await connected(at)).map((one) => one.key)

describe("until something is saved", () => {
  it("takes the newest Opus at medium effort from Anthropic", async () => {
    const [first] = await connected(withEnv({ ANTHROPIC_API_KEY: key }))
    expect(first).toMatchObject({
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

  it("uses the server's key of Anthropic first, and then that of OpenRouter", async () => {
    const both = { ANTHROPIC_API_KEY: key, OPENROUTER_API_KEY: OTHER_KEY }
    expect(await keysOf(withEnv(both))).toEqual([key, OTHER_KEY])
    expect((await connected(withEnv(both)))[1]?.provider).toMatchObject({
      endpoint: "https://openrouter.ai/api/v1",
      model: "~anthropic/claude-opus-latest",
      effort: "medium",
    })
  })

  it("says where to enter a key when there is none", async () => {
    expect(await connectAgent(withEnv({}))).toMatchObject({
      ok: false,
      refusal: { error: expect.stringContaining("settings") as string },
    })
  })
})

describe("the list of keys", () => {
  it("has several of one provider, each with its own model and effort", async () => {
    const at = withEnv({})
    await add(at, "anthropic", { name: "Credit of January", effort: "high" })
    await add(at, "anthropic", {
      ...{ name: "Work", key: `${key}-b`, model: "claude-haiku-5-5" },
      effort: "low",
    })
    await add(at, "openrouter", { key: OTHER_KEY, model: "maker/one" })
    expect(
      (await connected(at)).map(({ key: one, provider }) => [
        ...[one, provider.model, provider.effort],
      ])
    ).toEqual([
      [key, "claude-opus-9", "high"],
      [`${key}-b`, "claude-haiku-5-5", "low"],
      [OTHER_KEY, "maker/one", "medium"],
    ])
    expect((await showAgent(at)).credentials.map(({ name }) => name)).toEqual([
      "Credit of January",
      "Work",
      "OpenRouter",
    ])
  })

  it("puts a new one first when that is asked, and keeps every other order", async () => {
    const at = withEnv({})
    const router = await add(at, "openrouter", { key: OTHER_KEY })
    const mine = await add(at, "anthropic", { place: "first" })
    expect(await keysOf(at)).toEqual([key, OTHER_KEY])
    expect((await orderCredentials(at, [router, mine])).ok).toBe(true)
    expect(await keysOf(at)).toEqual([OTHER_KEY, key])
    // Naming one puts it first, and the rest stays behind it.
    await orderCredentials(at, [mine])
    expect(await keysOf(at)).toEqual([key, OTHER_KEY])
    expect(await orderCredentials(at, ["gone"])).toMatchObject({
      refusal: { reason: "no_credential" },
    })
  })

  it("holds the server's own keys too: they can be moved and changed, and not removed", async () => {
    const at = withEnv({ OPENROUTER_API_KEY: OTHER_KEY })
    await add(at, "anthropic")
    expect(await keysOf(at)).toEqual([OTHER_KEY, key])
    await orderCredentials(
      at,
      (await readCredentials(at)).map(({ id }) => id).reverse()
    )
    expect(await keysOf(at)).toEqual([key, OTHER_KEY])
    const id = "server-openrouter"
    const changed = { id, key: undefined, model: "maker/two" }
    expect((await saveCredential(at, saving("openrouter", changed))).ok).toBe(
      true
    )
    expect((await connected(at))[1]?.provider.model).toBe("maker/two")
    expect(await removeCredential(at, id)).toMatchObject({
      refusal: { reason: "of_server" },
    })
    // It goes with the server's setting.
    expect(await keysOf(withEnv({}))).toEqual([key])
  })

  it("loses a key for good when it is removed", async () => {
    const at = withEnv({})
    const id = await add(at, "anthropic")
    await add(at, "openrouter", { key: OTHER_KEY })
    expect((await removeCredential(at, id)).ok).toBe(true)
    expect(await keysOf(at)).toEqual([OTHER_KEY])
    for (const again of [
      () => removeCredential(at, id),
      () => saveCredential(at, saving("anthropic", { id })),
    ])
      expect(await again()).toMatchObject({
        refusal: { reason: "no_credential" },
      })
  })
})

describe("what was saved when there was one key for each provider", () => {
  /** As the program before the list wrote it. */
  async function before(at: ProviderTools): Promise<void> {
    await add(at, "anthropic", { effort: "high" })
    await add(at, "openrouter", { key: OTHER_KEY, model: "maker/one" })
    const found = await tools.store.read("agent/owner/credentials.json")
    const { credentials } = JSON.parse(
      new TextDecoder().decode(found?.body)
    ) as { credentials: Record<string, unknown>[] }
    const [anthropic, openrouter] = credentials.map(
      ({ api, endpoint, model, effort, key: sealed }) => ({
        ...{ api, endpoint, model, effort, key: sealed },
      })
    )
    await tools.store.remove(["agent/owner/credentials.json"])
    await tools.store.write(
      "agent/owner/provider.json",
      JSON.stringify({
        version: 1,
        used: "openrouter",
        providers: { anthropic, openrouter },
      })
    )
  }

  it("still answers, the one in use first", async () => {
    const at = withEnv({})
    await before(at)
    expect(await keysOf(at)).toEqual([OTHER_KEY, key])
    expect((await showAgent(at)).credentials).toMatchObject([
      { id: "openrouter", name: "OpenRouter", model: "maker/one" },
      { id: "anthropic", name: "Anthropic", effort: "high" },
    ])
  })

  it("moves into the list with the first change, and a removed key goes from both", async () => {
    const at = withEnv({})
    await before(at)
    await orderCredentials(at, ["anthropic"])
    expect(await keysOf(at)).toEqual([key, OTHER_KEY])
    await removeCredential(at, "openrouter")
    expect(await keysOf(at)).toEqual([key])
    await tools.store.remove(["agent/owner/credentials.json"])
    expect(await keysOf(at)).toEqual([key])
  })
})

describe("a key that was entered in the app", () => {
  it("is neither stored in the open nor shown", async () => {
    const at = withEnv({})
    await add(at, "anthropic")
    expect(await stored()).not.toContain(key)
    const shown = await showAgent(at)
    expect(shown.credentials[0]?.key).toEqual({
      state: "saved",
      savedTs: tools.now(),
    })
    expect(JSON.stringify(shown)).not.toContain("made-up")
  })

  it("stays when something else about it is changed", async () => {
    const at = withEnv({})
    const id = await add(at, "anthropic")
    const over = { id, key: undefined, effort: "high", name: "Mine" } as const
    expect((await saveCredential(at, saving("anthropic", over))).ok).toBe(true)
    expect(await connected(at)).toMatchObject([
      { key, provider: { effort: "high" } },
    ])
  })

  it("has to be entered again after the secret of the server has changed", async () => {
    const id = await add(withEnv({}), "anthropic")
    const later = withEnv({ OWNER_ACCESS_KEY: "another-made-up-access-key" })
    expect((await showAgent(later)).credentials[0]?.key.state).toBe(
      "unreadable"
    )
    expect(await connectAgent(later)).toMatchObject({
      refusal: { error: expect.stringContaining("Enter it again") as string },
    })
    expect(
      await saveCredential(later, saving("anthropic", { id, key: undefined }))
    ).toMatchObject({ refusal: { reason: "no_key" } })
    // The next one steps in for a key that cannot be opened.
    await add(later, "openrouter", { key: OTHER_KEY })
    expect(await keysOf(later)).toEqual([OTHER_KEY])
  })

  it("is not saved without a secret to lock it with", async () => {
    const at = { ...withEnv({}), env: {} }
    expect(await saveCredential(at, saving("anthropic"))).toMatchObject({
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
    await saveCredential(
      at,
      other({ endpoint: "https://api.example.com/v1/chat/completions" })
    )
    // A choice for one message counts at Anthropic alone.
    const choice = { model: "claude-haiku-5-5", effort: "max" } as const
    expect((await connected(at, choice))[0].provider).toEqual({
      api: "openai",
      endpoint: "https://api.example.com/v1",
      model: "maker-large",
      effort: "medium",
    })
  })

  it("keeps its key for another path, and never sends it to another server", async () => {
    const at = withEnv({})
    const id = await add(at, "other", { model: "maker-large" })
    const moved = (endpoint: string) =>
      saveCredential(at, other({ id, key: undefined, endpoint }))
    expect(await moved("https://api.example.com/v2")).toMatchObject({
      ok: true,
    })
    expect(await moved("https://api.elsewhere.example/v2")).toMatchObject({
      refusal: { reason: "no_key" },
    })
    expect((await connected(at))[0].provider.endpoint).toBe(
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
    expect(await saveCredential(withEnv({}), other(over))).toMatchObject({
      ok: false,
      refusal: { reason },
    })
    expect(await stored()).toBe("")
  })

  it("does not change where Anthropic and OpenRouter are", async () => {
    const at = withEnv({})
    await add(at, "anthropic")
    expect((await connected(at))[0].provider).toMatchObject({
      api: "anthropic",
      endpoint: "https://api.anthropic.com",
    })
  })
})

describe("a key that the provider refuses", () => {
  const request = {
    messages: [{ role: "user" as const, content: "Hello" }],
    tools: [],
    max_output_tokens: 100,
  }
  const on = { text: () => undefined, signal: new AbortController().signal }

  it("is written down with the reason, until it answers again", async () => {
    let isEmpty = true
    const { fetch } = fakeOpenAi(() =>
      isEmpty
        ? { status: 402, message: "Insufficient credits" }
        : { text: "ready" }
    )
    const at = withEnv({}, fetch)
    await add(at, "openrouter", { key: OTHER_KEY, model: "maker/one" })
    const ask = async () => {
      const [asker] = askersOf(await connected(at), at)
      await asker.ask(request, on)
    }
    const refused = async () =>
      (await showAgent(at)).credentials[0]?.refused ?? null
    expect(await refused()).toBeNull()
    await expect(ask()).rejects.toThrow()
    expect(await refused()).toEqual({
      ts: tools.now(),
      text: expect.stringContaining("Insufficient credits") as string,
    })
    isEmpty = false
    await ask()
    expect(await refused()).toBeNull()
  })

  it("is not written down when the provider is only away", async () => {
    const { fetch } = fakeOpenAi(() => ({ status: 503, message: "Busy" }))
    const at = withEnv({}, fetch)
    await add(at, "openrouter", { key: OTHER_KEY, model: "maker/one" })
    const [asker] = askersOf(await connected(at), at)
    await expect(asker.ask(request, on)).rejects.toThrow()
    expect((await showAgent(at)).credentials[0]?.refused).toBeNull()
  })
})

it("gives a coding session the model of the first key that Stella's program knows", async () => {
  const at = withEnv({})
  expect((await modelForCoding(at))?.model).toMatch(/^anthropic\/claude-opus/)
  await add(at, "other", { model: "maker-large" })
  expect(await modelForCoding(at)).toBeNull()
  await add(at, "openrouter", { key: OTHER_KEY, model: "maker/one" })
  expect(await modelForCoding(at)).toEqual({
    model: "openrouter/maker/one",
    effort: "medium",
  })
  await add(at, "anthropic", { place: "first", effort: "high" })
  expect(await modelForCoding(at)).toEqual({
    model: "anthropic/claude-opus-9",
    effort: "high",
  })
})

describe("Anthropic's models", () => {
  it("can be picked for one message, with an effort that the model knows", async () => {
    const at = withEnv({ ANTHROPIC_API_KEY: key })
    const choice = { model: "claude-haiku-5-5", effort: "xhigh" } as const
    expect((await connected(at, choice))[0].provider).toMatchObject({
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

describe("the test of one key", () => {
  it("says that its model answered", async () => {
    const at = withEnv({ ANTHROPIC_API_KEY: key })
    expect(await testCredential(at, "server-anthropic")).toEqual({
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
    const answer = await testCredential(at, "server-openrouter")
    expect(answer).toMatchObject({ ok: true, value: { works: false } })
    expect(JSON.stringify(answer)).toContain("OpenRouter refused the key")
    for (const text of [JSON.stringify(answer), await stored()])
      expect(text).not.toContain(OTHER_KEY)
  })

  it("does not ask for a key that is gone", async () => {
    expect(await testCredential(withEnv({}), "gone")).toMatchObject({
      refusal: { reason: "no_key" },
    })
  })
})

it.each(["provider", "credentials"])(
  "does not break on a document of %s that cannot be read",
  async (name) => {
    await tools.store.write(`agent/owner/${name}.json`, '{"version":9}')
    const at = withEnv({})
    expect(await readCredentials(at)).toEqual([])
    await add(at, "anthropic")
    expect(await keysOf(at)).toEqual([key])
  }
)

describe("the agent itself", () => {
  const asker = (env: Record<string, string> = {}) => ({
    viewer: OWNER,
    tools: {
      ...tools,
      env: { ...LOCK, OPENROUTER_API_KEY: OTHER_KEY, ...env },
    },
    via: "app" as const,
    conversation: "talk",
  })
  const at = () => ({ ...asker().tools, viewer: OWNER })

  it("can read which models answer, and gets no key", async () => {
    const answer = await invoke("agent_settings_read", {}, asker())
    expect(answer).toMatchObject({
      ok: true,
      value: {
        value: {
          keys: [{ id: "server-openrouter", provider: "openrouter" }],
          lacks: ["STELLA_URL", "STELLA_TOKEN"],
        },
      },
    })
    expect(JSON.stringify(answer)).not.toContain(OTHER_KEY)
  })

  it("can change the model and the effort of the first key, and it is written down", async () => {
    const input = { model: "maker/two", effort: null }
    const answer = await invoke("agent_settings_save", input, asker())
    expect(answer).toMatchObject({
      ok: true,
      value: { approval: { state: "done" } },
    })
    expect((await connected(at()))[0].provider).toMatchObject(input)
  })

  it("can put another key first", async () => {
    const id = await add(at(), "anthropic")
    const answer = await invoke("agent_settings_save", { order: [id] }, asker())
    expect(answer).toMatchObject({ ok: true })
    expect(await keysOf(at())).toEqual([key, OTHER_KEY])
  })

  it("cannot change a key that is not there", async () => {
    expect(
      await invoke(
        "agent_settings_save",
        { id: "gone", effort: "high" },
        asker()
      )
    ).toMatchObject({ ok: false, refusal: { reason: "no_key" } })
  })
})

describe("another tenant", () => {
  const as = (name: string): ProviderTools => ({
    ...withEnv({ ANTHROPIC_API_KEY: key, OPENROUTER_API_KEY: OTHER_KEY }),
    viewer: { userId: `user-${name}`, role: "member", accountId: name },
  })

  it("never talks with the keys of the server, which are the owner's", async () => {
    const shown = await showAgent(as("tenant-a"))
    expect(shown.credentials).toEqual([])
    expect(JSON.stringify(shown)).not.toContain(key.slice(-4))
    expect(await connectAgent(as("tenant-a"), {})).toMatchObject({ ok: false })
  })

  it("has keys of its own, which nobody else sees or uses", async () => {
    const id = await add(as("tenant-a"), "anthropic")
    expect((await showAgent(as("tenant-a"))).credentials).toHaveLength(1)
    for (const other of [as("tenant-b"), withEnv({})]) {
      expect((await showAgent(other)).credentials).toEqual([])
      expect((await connectAgent(other, {})).ok).toBe(false)
      await removeCredential(other, id)
    }
    expect(await connected(as("tenant-a"), {})).toHaveLength(1)
  })
})
