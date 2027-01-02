/**
 * Which models answer for the agent, as the pages see them and as they ask for a change. A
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
  /** When it was entered in the app. */
  savedTs: number | null
}

export interface RefusalShown {
  ts: number
  /** What the provider said. */
  text: string
}

/** The most letters of a name that somebody gives a key. */
export const MOST_NAME = 60

/** One key with its own model and effort. A provider can have several. */
export interface CredentialShown extends Provider {
  id: string
  /** What the owner calls it. */
  name: string
  provider: ProviderId
  key: KeyShown
  /** The last time the provider refused it, unless it has answered since. */
  refused: RefusalShown | null
}

export interface AgentSettingsShown {
  /** The first one answers. The next one steps in when it cannot. */
  credentials: CredentialShown[]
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
      /** Null for a new one. */
      id: string | null
      /** "" for the name of its provider. */
      name: string
      provider: ProviderId
      /** Left out: the saved one stays. */
      key?: string
      /** Where a new one goes. The last, unless it says so. */
      place?: "first" | "last"
    })
  | { kind: "remove"; id: string }
  /** The ids in the order in which they are used. */
  | { kind: "order"; ids: string[] }
  /** Asks the model of one key for one word. */
  | { kind: "test"; id: string }

export interface TestShown {
  works: boolean
  text: string
}

/** The one that answers now, as far as the page can know. */
export const answering = ({
  credentials,
}: Pick<AgentSettingsShown, "credentials">): CredentialShown | null =>
  credentials.find(({ key }) => key.state !== "unreadable") ?? null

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
  { credentials, claudes }: AgentSettingsShown,
  picked: Picked
): PanelChoice | null {
  const provider = answering({ credentials })
  if (!provider || !isAnthropic(provider)) return null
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
  const { kind, id, ids, name, provider, place, ...rest } = value as Record<
    string,
    unknown
  >
  const { api, endpoint, model, effort, key } = rest
  if (kind === "test" || kind === "remove") return typeof id === "string"
  if (kind === "order")
    return Array.isArray(ids) && ids.every((one) => typeof one === "string")
  return (
    kind === "save" &&
    (id === null || typeof id === "string") &&
    typeof name === "string" &&
    isProviderId(provider) &&
    (place === undefined || place === "first" || place === "last") &&
    isApi(api) &&
    typeof endpoint === "string" &&
    typeof model === "string" &&
    (effort === null || isEffort(effort)) &&
    (key === undefined || typeof key === "string")
  )
}
