/**
 * One turn: a message of the owner, as many model answers and tool calls as it takes, and
 * the reply. Stella decides the order. This file answers what Stella asks for, picks the
 * model for each answer and counts the money.
 */
import { type Grade, type Offer, rank, tokensIn } from "./models"
import { type AskModel, ModelError } from "./openrouter"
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
  /** The input was wrong. After two of these a better model goes on. */
  misused?: boolean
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
  costUsd: number
  /** Every model that answered, in order, once. */
  models: string[]
}

export interface TurnParts {
  stella: Stella
  ask: AskModel
  offers: readonly Offer[]
  grade: Grade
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

const MOST_STEPS = 24
const MOST_OUTPUT = 6_000
/** How many models are tried for one answer. */
const MOST_TRIES = 4

export async function runTurn(parts: TurnParts): Promise<TurnEnd> {
  const { stella, tools, messages, emit, limitUsd, callTool } = parts
  // Ends whatever still runs for a turn that is over.
  const over = new AbortController()
  const signal = AbortSignal.any([parts.signal, over.signal])
  const router = createRouter(parts, signal)
  const known = new Set(tools.map(({ name }) => name))

  const turn = await stella.start(
    {
      provider_id: "openrouter",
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
      engine: { max_output_tokens: MOST_OUTPUT },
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
      router.disappointed()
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
    if (answer.misused) router.disappointed()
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
      const result = await router.answer(asked)
      await stella.answerModel(turn, request, { result })
    } catch (error) {
      if (!(error instanceof ModelError)) throw error
      router.problem = error
      await stella.answerModel(turn, request, { problem: error.message })
    }
  }

  const end = (ok: boolean, text: string): TurnEnd => ({
    ok,
    text,
    costUsd: router.spent,
    models: [...router.used],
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
          return end(false, whyNot(router, limitUsd))
        case "event":
        case "turn_held":
        case "turn_released":
        case "requery_request":
          break
      }
    return end(false, whyNot(router, limitUsd))
  } catch (error) {
    throw broken[0] ?? error
  } finally {
    over.abort()
    // Without a reader Stella would drop the turn by itself, only later.
    if (!isComplete) await stella.cancel(turn).catch(() => undefined)
  }
}

interface Router {
  answer(request: CompletionRequest): Promise<CompletionResult>
  /** The model called a tool that is not there or used one wrongly. */
  disappointed(): void
  spent: number
  used: Set<string>
  problem: ModelError | null
}

function createRouter(
  { ask, offers, emit, limitUsd, grade: first }: TurnParts,
  signal: AbortSignal
): Router {
  let grade = first
  let mistakes = 0
  let held: string | null = null
  const out = new Set<string>()
  const better = (): void => {
    grade = Math.min(3, grade + 1) as Grade
    // The one that failed was not good enough, whatever its grade says.
    if (held) out.add(held)
    held = null
    mistakes = 0
  }
  const router: Router = {
    spent: 0,
    used: new Set(),
    problem: null,
    disappointed() {
      if (++mistakes >= 2) better()
    },
    async answer(request) {
      const tokens = tokensIn(request)
      let last: ModelError | null = null
      for (let tries = 0; tries < MOST_TRIES; tries++) {
        if (router.spent >= limitUsd)
          throw new ModelError("The turn has spent its limit.", "key")
        const model = rank(offers, { grade, tokens, held }).find(
          ({ id }) => !out.has(id)
        )?.id
        if (!model) break
        emit({ type: "answer", again: tries > 0 })
        try {
          const result = await ask(model, request, {
            text: (text) => emit({ type: "text", text }),
            signal,
          })
          router.spent += result.cost_usd
          router.used.add(model)
          held = model
          return result
        } catch (error) {
          if (!(error instanceof ModelError)) throw error
          router.spent += error.cost
          last = error
          if (error.kind === "key") throw error
          if (error.kind === "unfit") {
            held = model
            better()
          } else out.add(model)
        }
      }
      throw last ?? new ModelError("No model can take this request.")
    },
  }
  return router
}

/** Why a turn ended without a reply, for the owner. */
function whyNot({ spent, problem }: Router, limitUsd: number): string {
  if (spent >= limitUsd)
    return "This took more than one message may cost, so I stopped. Ask for less at once, or raise the limit."
  if (problem?.kind === "key")
    return "OpenRouter refused the key, or its credit is used up. Check the key and the credit at OpenRouter."
  if (problem) return "No model could answer. Try again in a minute."
  return "I did not get to an answer. Try a smaller question."
}
