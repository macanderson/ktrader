/** One answer from the model of a provider, in Stella's words. */
import { askAnthropic } from "./anthropic"
import type { AskModel } from "./answer"
import { askOpenAi } from "./openai"
import type { Provider } from "./provider"

export interface Connection {
  /** The model has to be a real one here: `claudeFor` has the one behind "newest:opus". */
  provider: Provider
  key: string
  /** Whether to tell a model of Anthropic's API that it may think. Unless said, it may when it has an effort. */
  thinks?: boolean
  fetch?: typeof fetch
}

/** Made anew for each turn: it keeps the thoughts of the turn. */
export const askModel = ({
  provider,
  thinks = provider.effort !== null,
  ...rest
}: Connection): AskModel =>
  provider.api === "anthropic"
    ? askAnthropic({ ...provider, ...rest, thinks })
    : askOpenAi({ ...provider, ...rest })
