/**
 * Who answers for the agent: one address, one model and one effort. Types and checks only,
 * so the settings page reads this file too. `ask.ts` does the asking.
 */

/** The two ways to talk to a model that every provider offers one of. */
export const APIS = ["anthropic", "openai"] as const
export type Api = (typeof APIS)[number]

/** How hard a model thinks, from the least to the most. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const
export type Effort = (typeof EFFORTS)[number]

export interface Provider {
  api: Api
  /** As `readEndpoint` answers it. */
  endpoint: string
  /** The provider's own name for the model. At Anthropic also "newest:opus" (`claude.ts`). */
  model: string
  /** Null for a model that has none: nothing about it is sent then. */
  effort: Effort | null
}

export const ANTHROPIC_ENDPOINT = "https://api.anthropic.com"
export const OPENROUTER_ENDPOINT = "https://openrouter.ai/api/v1"
const OPENAI_HOST = "api.openai.com"

type Where = Pick<Provider, "api" | "endpoint">

/** Anthropic itself. Only there are the models and their efforts known, so only there can one be picked for each message. */
export const isAnthropic = ({ api, endpoint }: Where): boolean =>
  api === "anthropic" && endpoint === ANTHROPIC_ENDPOINT
export const isOpenRouter = ({ endpoint }: Pick<Where, "endpoint">): boolean =>
  endpoint === OPENROUTER_ENDPOINT
export const isOpenAi = ({ endpoint }: Pick<Where, "endpoint">): boolean =>
  hostOf(endpoint) === OPENAI_HOST

export const hostOf = (endpoint: string): string => new URL(endpoint).host

/** The provider's name in a sentence. */
export const providerName = (provider: Where): string =>
  isAnthropic(provider)
    ? "Anthropic"
    : isOpenRouter(provider)
      ? "OpenRouter"
      : hostOf(provider.endpoint)

export const isApi = (value: unknown): value is Api =>
  APIS.some((api) => api === value)
export const isEffort = (value: unknown): value is Effort =>
  EFFORTS.some((effort) => effort === value)

/** What each API adds to the address by itself. People copy it along from the provider's docs. */
const ADDED: Record<Api, RegExp> = {
  anthropic: /(\/v1)?(\/messages)?\/*$/,
  openai: /(\/chat\/completions)?\/*$/,
}

/** An address as somebody typed it, or what is wrong with it. The key goes there, so it has to be encrypted on the way. */
export function readEndpoint(
  api: Api,
  typed: string
): { endpoint: string } | { problem: string } {
  const url = URL.parse(typed.trim())
  if (url?.protocol !== "https:")
    return {
      problem: "Enter the whole address, like https://api.example.com/v1.",
    }
  if (url.username || url.password || url.search || url.hash)
    return {
      problem:
        "Enter the address alone, without a password, a question mark or a # in it.",
    }
  return { endpoint: url.origin + url.pathname.replace(ADDED[api], "") }
}

/** A model's name as providers write them: no space and no line break. */
export const isModelName = (value: unknown): value is string =>
  typeof value === "string" && /^[!-~]{1,200}$/.test(value)

/** A key as providers hand them out. Anything else would not fit into a header. */
export const isKey = (value: unknown): value is string =>
  typeof value === "string" && /^[!-~]{8,1000}$/.test(value)
