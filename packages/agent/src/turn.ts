/**
 * One turn: a message of the owner, as many model answers and tool calls as it takes, and
 * the reply. Stella decides the order. This file answers what Stella asks for, always with
 * the one model that was chosen, and counts the money.
 */
import { setTimeout as sleep } from "node:timers/promises"

import { type AskModel, type ModelAnswer, ModelError } from "./answer"
import type { TokensUsed } from "./claude"
import { hostOf, type Provider, providerName } from "./provider"
import type { Purse } from "./purse"
import type { Stella } from "./stella"
import type { CompletionRequest, CompletionResult, Message } from "./wire"

export interface Tool {
  name: string
  description: string
  /** JSON Schema of the input. */
  input: unknown
  readOnly: boolean
}

export interface ToolAnswer {
  ok: boolean
  /** For the model. */
  text: string
}

export type TurnEvent =
  /** A new answer begins. What `text` brought before in this step is replaced when `again`. */
  | { type: "answer"; again: boolean }
  | { type: "text"; text: string }
  | {
      type: "tool"
      id: string
      name: string
      state: "started" | "done" | "failed"
    }

export interface TurnEnd {
  ok: boolean
  /** The last words of the model, or why there are none. */
  text: string
  /** `Purse.costUsd` */
  costUsd: number | null
  /** The model, once it has answered. */
  models: string[]
}

export interface TurnParts {
  stella: Stella
  /** Asks the model of `provider`. Made anew for each turn. */
  ask: AskModel
  provider: Provider
  messages: Message[]
  tools: readonly Tool[]
  callTool: (
    name: string,
    input: unknown,
    signal: AbortSignal
  ) => Promise<ToolAnswer>
  emit: (event: TurnEvent) => void
  signal: AbortSignal
  /** Made anew for each turn. It says what the turn has spent, also when it fails. */
  purse: Purse
}

/** The most answers of the model in one turn. A turn that needs more ends without a reply. */
export const MOST_STEPS = 24
/** What a model writes in one answer. Thinking counts as well, so one that is told to think gets more. */
const MOST_OUTPUT = { thinking: 16_000, plain: 6_000 }
/** How often the model is asked for one answer. */
const MOST_TRIES = 3
/** A provider can ask to be left alone for longer than anybody waits for an answer. */
const LONGEST_WAIT_MS = 20_000

export async function runTurn(parts: TurnParts): Promise<TurnEnd> {
  const { stella, provider, tools, messages, emit, purse, callTool } = parts
  // Ends whatever still runs for a turn that is over.
  const over = new AbortController()
  const signal = AbortSignal.any([parts.signal, over.signal])
  const model = createModel(parts, signal)
  const known = new Set(tools.map(({ name }) => name))

  const turn = await stella.start(
    {
      // Stella learns by this name how its count of tokens differs from the provider's.
      provider_id: hostOf(provider.endpoint),
      messages,
      tools: tools.map(({ name, description, input, readOnly }) => ({
        version: 1,
        schema: {
          name,
          description,
          input_schema: input,
          read_only: readOnly,
        },
        risk: readOnly ? "low" : "medium",
        requires_approval: false,
        provenance: "declared",
        idempotent: readOnly,
      })),
      max_steps: MOST_STEPS,
      // Longer than the slowest answer can take with every try.
      reverse_request_timeout_ms: 280_000,
      budget: { mode: "enforced", turn_limit_usd: purse.limitUsd },
      engine: {
        max_output_tokens:
          MOST_OUTPUT[provider.effort === null ? "plain" : "thinking"],
      },
    },
    parts.signal
  )

  /** The first thing that went wrong while answering. It ends the turn. */
  const broken: Error[] = []
  /** The calls of tools that began. A change that one of them makes is carried out to its end. */
  const calls: Promise<void>[] = []
  const work = (job: Promise<void>): void => {
    job.catch((error: unknown) => {
      broken.push(error instanceof Error ? error : new Error(String(error)))
      over.abort()
    })
  }

  async function answerTool(
    request: string,
    name: string,
    input: unknown
  ): Promise<void> {
    if (!known.has(name)) {
      await stella.answerTool(turn, request, {
        error: { message: `There is no tool named ${name}.` },
      })
      return
    }
    emit({ type: "tool", id: request, name, state: "started" })
    const answer = await callTool(name, input, signal)
    emit({
      type: "tool",
      id: request,
      name,
      state: answer.ok ? "done" : "failed",
    })
    await stella.answerTool(
      turn,
      request,
      answer.ok
        ? { ok: { content: answer.text } }
        : { error: { message: answer.text } }
    )
  }

  async function answerModel(
    request: string,
    asked: CompletionRequest
  ): Promise<void> {
    try {
      await stella.answerModel(turn, request, {
        result: await model.answer(asked),
      })
    } catch (error) {
      if (!(error instanceof ModelError)) throw error
      model.problem = error
      await stella.answerModel(turn, request, { problem: error.message })
    }
  }

  const end = (ok: boolean, text: string): TurnEnd => ({
    ok,
    text,
    costUsd: purse.costUsd,
    models: model.hasAnswered ? [provider.model] : [],
  })
  let isComplete = false
  try {
    for await (const frame of stella.frames(turn, signal))
      switch (frame.type) {
        case "provider_request":
          work(answerModel(frame.request_id, frame.request))
          break
        case "tool_request": {
          const call = answerTool(frame.request_id, frame.name, frame.input)
          calls.push(call)
          work(call)
          break
        }
        case "turn_complete":
          isComplete = true
          if (frame.outcome.status === "completed")
            return end(true, frame.outcome.text)
          return end(false, whyNot(model, provider, purse))
        case "event":
        case "turn_held":
        case "turn_released":
        case "requery_request":
          break
      }
    return end(false, whyNot(model, provider, purse))
  } catch (error) {
    throw broken[0] ?? error
  } finally {
    over.abort()
    // Without a reader Stella would drop the turn by itself, only later.
    if (!isComplete) await stella.cancel(turn).catch(() => undefined)
    // Whoever waits for this turn may be stopped right after it, and a call with it.
    await Promise.allSettled(calls)
  }
}

interface Model {
  /** With what the answer counts as its cost, so that Stella holds the same limit. */
  answer(request: CompletionRequest): Promise<CompletionResult>
  hasAnswered: boolean
  problem: ModelError | null
}

/** A token has three letters or more, so this is rather too many than too few. */
const tokensIn = (text: string): number => Math.ceil(text.length / 3)

/** What an answer read and wrote, by its letters. */
const usedByLetters = (
  request: CompletionRequest,
  written: string
): TokensUsed => ({
  read: tokensIn(JSON.stringify(request)),
  cached: 0,
  intoCache: 0,
  written: tokensIn(written),
})

const usedBy = (
  request: CompletionRequest,
  { usage, text, tool_calls: calls }: ModelAnswer
): TokensUsed =>
  usage.reported
    ? {
        read: usage.input_tokens,
        cached: usage.cached_input_tokens,
        intoCache: 0,
        written: usage.output_tokens,
      }
    : usedByLetters(request, text + JSON.stringify(calls))

function createModel(
  { ask, emit, purse, provider }: TurnParts,
  signal: AbortSignal
): Model {
  const model: Model = {
    hasAnswered: false,
    problem: null,
    async answer(request) {
      for (let tries = 1; ; tries++) {
        if (purse.spentUsd >= purse.limitUsd)
          throw new ModelError("The turn has spent its limit.", "request")
        emit({ type: "answer", again: tries > 1 })
        let heard = ""
        try {
          const answer = await ask(request, {
            text(text) {
              heard += text
              emit({ type: "text", text })
            },
            signal,
          })
          model.hasAnswered = true
          const { costUsd, ...result } = answer
          return {
            ...result,
            cost_usd: purse.pay({
              model: provider.model,
              costUsd,
              used: usedBy(request, answer),
            }),
          }
        } catch (error) {
          purse.pay({
            model: provider.model,
            // One that was stopped in the middle fails with another error.
            costUsd: error instanceof ModelError ? error.cost : null,
            used: usedByLetters(request, heard),
          })
          if (!(error instanceof ModelError)) throw error
          const { kind, waitMs } = error
          if (kind === "key" || kind === "request" || tries === MOST_TRIES)
            throw error
          if (kind === "down")
            await sleep(
              Math.min(waitMs ?? 1_000 * 2 ** tries, LONGEST_WAIT_MS),
              undefined,
              { signal }
            )
        }
      }
    },
  }
  return model
}

/** Why a turn ended without a reply, for the owner. */
function whyNot(
  { problem }: Model,
  provider: Provider,
  { spentUsd, limitUsd }: Purse
): string {
  if (spentUsd >= limitUsd)
    return "This took more than one message may cost, so I stopped. Ask for less at once, or raise the limit."
  return problem
    ? problemWords(problem, provider)
    : "I did not get to an answer. Try a smaller question."
}

/** What is wrong with the provider, the key or the model, and what to do about it. */
export function problemWords(
  { kind, message }: ModelError,
  provider: Provider
): string {
  const name = providerName(provider)
  switch (kind) {
    case "key":
      return `${name} refused the key, or its credit is used up. Check both there, or save another key in the settings. ${message}`
    case "request":
      return `${name} did not take the request. ${message}`
    case "down":
      return `${name} did not answer. Try again in a minute. ${message}`
    case "unfit":
      return `The answer of the model could not be used. Try again, or choose another model. ${message}`
  }
}
