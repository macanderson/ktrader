/**
 * Which model answers for the agent, as the pages see it and as they ask for a change. The
 * key itself goes to the server once, when it is entered, and never comes back.
 */
import type { Claude } from "@ktrader/agent/claude"
import {
  type Effort,
  isApi,
  isEffort,
  type Provider,
} from "@ktrader/agent/provider"

export const PROVIDER_IDS = ["anthropic", "openrouter", "other"] as const
export type ProviderId = (typeof PROVIDER_IDS)[number]

export const PROVIDER_NAMES: Record<ProviderId, string> = {
  anthropic: "Anthropic",
  openrouter: "OpenRouter",
  other: "Another provider",
}

export const EFFORT_NAMES: Record<Effort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
}

export interface KeyShown {
  state:
    | "saved" // Entered in the app.
    | "environment" // One of the server's environment variables.
    | "unreadable" // Saved, and the secret that it was locked with has changed since.
    | "none"
  /** When it was entered in the app. */
  savedTs: number | null
}

/** One provider with its own key, model and effort. "" for what nobody has entered yet. */
export interface ProviderShown extends Provider {
  key: KeyShown
}

export interface AgentSettingsShown {
  /** The one that answers. */
  used: ProviderId
  providers: Record<ProviderId, ProviderShown>
  /** Anthropic's models, the newest first. */
  claudes: Claude[]
  /** Whether that list came from Anthropic just now. Otherwise it is the short one in the code. */
  isLive: boolean
  /** The environment variables that the agent's server still needs. */
  lacks: string[]
}

export type AgentSettingsAsked =
  | (Provider & {
      kind: "save"
      id: ProviderId
      /** Left out: the saved one stays. Null: it is removed. */
      key?: string | null
    })
  /** Asks the model that is saved for one word. */
  | { kind: "test" }

export interface TestShown {
  works: boolean
  text: string
}

export const isProviderId = (value: unknown): value is ProviderId =>
  PROVIDER_IDS.some((id) => id === value)

/** The shape alone. The server says in words what is wrong with an address, a model or a key. */
export const isAgentSettingsAsked = (
  value: unknown
): value is AgentSettingsAsked => {
  if (typeof value !== "object" || value === null) return false
  const { kind, id, api, endpoint, model, effort, key } = value as Record<
    string,
    unknown
  >
  if (kind === "test") return true
  return (
    kind === "save" &&
    isProviderId(id) &&
    isApi(api) &&
    typeof endpoint === "string" &&
    typeof model === "string" &&
    (effort === null || isEffort(effort)) &&
    (key === undefined || key === null || typeof key === "string")
  )
}
