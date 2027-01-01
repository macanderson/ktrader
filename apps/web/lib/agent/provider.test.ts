import type { Claude } from "@ktrader/agent/claude"
import { EFFORTS } from "@ktrader/agent/provider"
import { describe, expect, it } from "vitest"

import { isTurnAsked } from "./conversation"
import {
  type AgentSettingsShown,
  answering,
  type CredentialShown,
  isAgentSettingsAsked,
  modelOptions,
  panelChoice,
} from "./provider"

const claude = (
  id: string,
  createdTs: number,
  over: Partial<Claude> = {}
): Claude => ({
  id,
  name: `Claude ${id.split("-").slice(1).join(" ")}`,
  createdTs,
  efforts: [...EFFORTS],
  thinks: true,
  ...over,
})
const CLAUDES = [
  claude("claude-opus-9", 9),
  claude("claude-sonnet-8", 8),
  claude("claude-opus-7", 7),
  claude("claude-haiku-1", 1, { efforts: [], thinks: false }),
]
const ANTHROPIC: CredentialShown = {
  id: "a",
  name: "Anthropic",
  provider: "anthropic",
  api: "anthropic",
  endpoint: "https://api.anthropic.com",
  model: "newest:opus",
  effort: "medium",
  key: { state: "saved", savedTs: 1 },
  refused: null,
}
const ROUTER: CredentialShown = {
  ...ANTHROPIC,
  id: "b",
  provider: "openrouter",
  api: "openai",
  endpoint: "https://openrouter.ai/api/v1",
  model: "maker/one",
}
const shown = (...credentials: CredentialShown[]): AgentSettingsShown => ({
  credentials: credentials.length > 0 ? credentials : [ANTHROPIC, ROUTER],
  claudes: CLAUDES,
  isLive: true,
  lacks: [],
})

describe("the lists below the message", () => {
  it("begin with what the settings say", () => {
    expect(panelChoice(shown(), {})).toMatchObject({
      model: "claude-opus-9",
      effort: "medium",
    })
  })

  it("put the newest of each family first, and older versions in a group", () => {
    expect(panelChoice(shown(), {})?.models).toEqual([
      { value: "claude-opus-9", label: "opus 9" },
      { value: "claude-sonnet-8", label: "sonnet 8" },
      { value: "claude-haiku-1", label: "haiku 1" },
      { value: "claude-opus-7", label: "opus 7", group: "Older versions" },
    ])
  })

  it("follow what was picked, and have no effort for a model without one", () => {
    const picked = { model: "claude-opus-7", effort: "max" } as const
    expect(panelChoice(shown(), picked)).toMatchObject(picked)
    expect(panelChoice(shown(), { model: "claude-haiku-1" })).toMatchObject({
      effort: null,
      efforts: [],
    })
  })

  it("keep a model that is no longer listed", () => {
    const choice = panelChoice(shown(), { model: "claude-opus-3" })
    expect(choice?.models.at(-1)?.value).toBe("claude-opus-3")
  })

  it("are there for Anthropic alone", () => {
    expect(panelChoice(shown(ROUTER, ANTHROPIC), {})).toBeNull()
    expect(panelChoice({ ...shown(), credentials: [] }, {})).toBeNull()
  })
})

it("names the first key that can be opened as the one that answers", () => {
  const locked = {
    ...ROUTER,
    key: { state: "unreadable", savedTs: 1 },
  } as const
  expect(answering(shown(locked, ANTHROPIC))).toBe(ANTHROPIC)
  expect(answering(shown(locked))).toBeNull()
})

it("offers the newest of a family and every version in the settings", () => {
  const options = modelOptions(CLAUDES, "newest:opus")
  expect(options[0]).toEqual({
    value: "newest:opus",
    label: "Newest Opus, now Claude opus 9",
    group: "Always the newest",
  })
  expect(options).toHaveLength(3 + CLAUDES.length)
  expect(modelOptions(CLAUDES, "claude-opus-3").at(-1)?.value).toBe(
    "claude-opus-3"
  )
})

it("tells what the settings may send from anything else", () => {
  const save = {
    kind: "save",
    id: null,
    name: "",
    provider: "other",
    api: "openai",
    endpoint: "",
    model: "",
    effort: null,
  }
  for (const good of [
    { kind: "test", id: "a" },
    { kind: "remove", id: "a" },
    { kind: "order", ids: ["b", "a"] },
    save,
    { ...save, id: "a", key: "k" },
    { ...save, key: "k", place: "first" },
  ])
    expect(isAgentSettingsAsked(good)).toBe(true)
  for (const bad of [
    null,
    {},
    { kind: "test" },
    { kind: "order", ids: [1] },
    { ...save, id: 5 },
    { ...save, provider: "toString" },
    { ...save, api: "other" },
    { ...save, effort: "most" },
    { ...save, key: null },
    { ...save, place: "second" },
  ])
    expect(isAgentSettingsAsked(bad)).toBe(false)
})

it("takes a model and an effort with a message, and nothing that is neither", () => {
  const asked = { conversation: "talk", message: "Hello", history: [] }
  const picked = { model: "claude-opus-9", effort: "high" }
  expect(isTurnAsked({ ...asked, ...picked })).toBe(true)
  expect(isTurnAsked({ ...asked, model: "two words" })).toBe(false)
  expect(isTurnAsked({ ...asked, effort: "most" })).toBe(false)
})
