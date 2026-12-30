/** Providers for tests. Nothing is ever sent to them: a test hands in its own `fetch`. */
import {
  ANTHROPIC_ENDPOINT,
  OPENROUTER_ENDPOINT,
  type Provider,
} from "../provider"

export const AT_ANTHROPIC: Provider = {
  api: "anthropic",
  endpoint: ANTHROPIC_ENDPOINT,
  model: "claude-opus-5-6",
  effort: "medium",
}
export const AT_OPENROUTER: Provider = {
  api: "openai",
  endpoint: OPENROUTER_ENDPOINT,
  model: "maker/model",
  effort: "medium",
}
