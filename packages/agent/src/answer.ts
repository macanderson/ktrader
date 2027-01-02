/** What asking a model comes to, whichever API it has. */
import type { CompletionRequest, CompletionResult } from "./wire"

/** The model did not answer, or not with something that can be used. */
export class ModelError extends Error {
  override readonly name = "ModelError"
  constructor(
    message: string,
    readonly kind:
      | "key" // The key is refused or has no credit left.
      | "request" // The provider does not take this request. It would not take it again either.
      | "down" // The model cannot answer now.
      | "unfit" = "down", // It answered and the answer makes no sense.
    {
      cost = 0,
      waitMs = null,
    }: {
      /** What the failed answer cost. Null when nobody knows, as for one that broke off. */
      cost?: number | null
      /** How long the provider wants to be left alone. */
      waitMs?: number | null
    } = {}
  ) {
    super(message)
    this.cost = cost
    this.waitMs = waitMs
  }
  readonly cost: number | null
  readonly waitMs: number | null
}

export interface ModelAnswer extends Omit<CompletionResult, "cost_usd"> {
  /** Null when neither the provider nor `claude.ts` knows it. */
  costUsd: number | null
}

export interface AskModel {
  (
    request: CompletionRequest,
    on: {
      text: (piece: string) => void
      /** What the model thinks, where its provider gives the words out. Left out: nobody reads it, so they are not asked for. */
      thinking?: (piece: string) => void
      signal: AbortSignal
    }
  ): Promise<ModelAnswer>
}

/** No model may be silent for longer than this, before its first word or later. */
export const SILENCE_MS = 60_000

/**
 * How providers say that the money or the limit of a key is used up, where the status does not:
 * Anthropic answers 400, OpenRouter 403 for the limit of one key, and OpenAI 429.
 */
const USED_UP =
  /credit balance is too low|reached your specified (?:\w+ )?API usage limits|exceeded your current quota|insufficient[_ ](?:quota|credits|balance)|key limit exceeded/i

/** The sort of a refusal, by the status that a provider answers with and what it says. */
export const refusalKind = (status: number, said = ""): ModelError["kind"] =>
  status === 401 || status === 402 || USED_UP.test(said)
    ? "key"
    : status === 408 || status === 429 || status >= 500
      ? "down"
      : "request"

/** What `retry-after` asks for. */
export function waitFrom(headers: Headers | null | undefined): number | null {
  const seconds = Number(headers?.get("retry-after") ?? Number.NaN)
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1_000 : null
}

/** For the model: what a tool answered. */
export const toolWords = (
  output: { ok: { content: string } } | { error: { message: string } }
): string =>
  "ok" in output ? output.ok.content : `Failed: ${output.error.message}`
