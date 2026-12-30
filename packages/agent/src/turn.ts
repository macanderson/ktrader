/**
 * One turn: a message of the owner, as many model answers and tool calls as it takes, and
 * the reply. Stella decides the order. This file answers what Stella asks for, always with
 * the one model that was chosen, and counts the money.
 */
import { setTimeout as sleep } from "node:timers/promises"

import { type AskModel, type ModelAnswer, ModelError } from "./answer"
import { hostOf, type Provider, providerName } from "./provider"
import type { Stella } from "./stella"
import type { CompletionRequest, Message } from "./wire"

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
  /** Null when the provider does not say it and `claude.ts` has no price. */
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
  limitUsd: number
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
  const { stella, provider, tools, messages, emit, limitUsd, callTool } = parts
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
      budget: { mode: "enforced", turn_limit_usd: limitUsd },
      engine: {
        max_output_tokens:
          MOST_OUTPUT[provider.effort === null ? "plain" : "thinking"],
      },
    },
    parts.signal
  )

  /** The first thing that went wrong while answering. It ends the turn. */
  const broken: Error[] = []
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
      const { costUsd, ...result } = await model.answer(asked)
      await stella.answerModel(turn, request, {
        result: { ...result, cost_usd: costUsd ?? 0 },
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
    costUsd: model.isPriced ? model.spent : null,
    models: model.hasAnswered ? [provider.model] : [],
  })
  let isComplete = false
  try {
    for await (const frame of stella.frames(turn, signal))
      switch (frame.type) {
        case "provider_request":
          work(answerModel(frame.request_id, frame.request))
          break
        case "tool_request":
          work(answerTool(frame.request_id, frame.name, frame.input))
          break
        case "turn_complete":
          isComplete = true
          if (frame.outcome.status === "completed")
            return end(true, frame.outcome.text)
          return end(false, whyNot(model, provider, limitUsd))
        case "event":
        case "turn_held":
        case "turn_released":
        case "requery_request":
          break
      }
    return end(false, whyNot(model, provider, limitUsd))
  } catch (error) {
    throw broken[0] ?? error
  } finally {
    over.abort()
    // Without a reader Stella would drop the turn by itself, only later.
    if (!isComplete) await stella.cancel(turn).catch(() => undefined)
  }
}

interface Model {
  answer(request: CompletionRequest): Promise<ModelAnswer>
  spent: number
  /** False once an answer came without its cost. */
  isPriced: boolean
  hasAnswered: boolean
  problem: ModelError | null
}

function createModel(
  { ask, emit, limitUsd }: TurnParts,
  signal: AbortSignal
): Model {
  const pay = (cost: number | null): void => {
    if (cost === null) model.isPriced = false
    else model.spent += cost
  }
  const model: Model = {
    spent: 0,
    isPriced: true,
    hasAnswered: false,
    problem: null,
    async answer(request) {
      for (let tries = 1; ; tries++) {
        if (model.spent >= limitUsd)
          throw new ModelError("The turn has spent its limit.", "request")
        emit({ type: "answer", again: tries > 1 })
        try {
          const answer = await ask(request, {
            text: (text) => emit({ type: "text", text }),
            signal,
          })
          pay(answer.costUsd)
          model.hasAnswered = true
          return answer
        } catch (error) {
          if (!(error instanceof ModelError)) throw error
          pay(error.cost)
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
  { spent, problem }: Model,
  provider: Provider,
  limitUsd: number
): string {
  if (spent >= limitUsd)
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
