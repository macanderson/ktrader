/**
 * Which model answers for the agent, as the pages see it and as they ask for a change. The
 * key itself goes to the server once, when it is entered, and never comes back.
 */
import {
  type Claude,
  claudeFor,
  effortFor,
  type Family,
  newestClaudes,
  newestOf,
} from "@ktrader/agent/claude"
import {
  type Effort,
  isAnthropic,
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

/** One line of a list to pick from, as `SelectField` and `InlineSelect` take it. */
interface Option<T extends string = string> {
  value: T
  label: string
  group?: string
}

const FAMILY_NAMES: Record<Family, string> = {
  opus: "Opus",
  sonnet: "Sonnet",
  haiku: "Haiku",
  fable: "Fable",
}

/** Anthropic's models for the settings: the newest of a family, whichever it is, or one version for good. */
export function modelOptions(
  claudes: readonly Claude[],
  saved: string
): Option[] {
  const options: Option[] = [
    ...newestClaudes(claudes).map(({ family, claude }) => ({
      value: newestOf(family),
      label: `Newest ${FAMILY_NAMES[family]}, now ${claude.name}`,
      group: "Always the newest",
    })),
    ...claudes.map(({ id, name }) => ({
      value: id,
      label: name,
      group: "One version",
    })),
  ]
  return options.some(({ value }) => value === saved)
    ? options
    : [...options, { value: saved, label: saved, group: "One version" }]
}

/** What was picked below the message. It belongs to the conversation. */
export interface Picked {
  model?: string
  effort?: Effort
}

export interface PanelChoice {
  model: string
  models: Option[]
  /** Null for a model that takes none. */
  effort: Effort | null
  efforts: Option<Effort>[]
}

const short = (name: string): string => name.replace(/^Claude /, "")

/** The two lists below the message, or null for a provider with its one model. */
export function panelChoice(
  { used, providers, claudes }: AgentSettingsShown,
  picked: Picked
): PanelChoice | null {
  const provider = providers[used]
  if (!isAnthropic(provider)) return null
  const newest = newestClaudes(claudes)
  const claude = claudeFor(picked.model ?? provider.model, claudes)
  const older = claudes.filter(
    ({ id }) => !newest.some((one) => one.claude.id === id)
  )
  const isListed = claudes.some(({ id }) => id === claude.id)
  return {
    model: claude.id,
    models: [
      ...newest.map(({ claude: { id, name } }) => ({
        value: id,
        label: short(name),
      })),
      ...[...older, ...(isListed ? [] : [claude])].map(({ id, name }) => ({
        value: id,
        label: short(name),
        group: "Older versions",
      })),
    ],
    effort: effortFor(claude, picked.effort ?? provider.effort),
    efforts: claude.efforts.map((effort) => ({
      value: effort,
      label: EFFORT_NAMES[effort],
    })),
  }
}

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
