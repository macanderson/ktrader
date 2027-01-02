/**
 * A model behind Anthropic's API, at Anthropic or at anybody else who speaks it.
 *
 * What a model thought is tied to the exact conversation before it, so within a turn its
 * answers go back as they came. Stella only adds to a turn, until it shortens a very long one.
 */
import Anthropic from "@anthropic-ai/sdk"

import {
  type AskModel,
  type ModelAnswer,
  ModelError,
  refusalKind,
  SILENCE_MS,
  toolWords,
  waitFrom,
} from "./answer"
import { type Claude, costOf } from "./claude"
import { type Effort, EFFORTS, isAnthropic, type Provider } from "./provider"
import { saidWithout } from "./refusal"
import type { CompletionRequest, Message } from "./wire"

interface Where {
  key: string
  endpoint: string
  fetch?: typeof fetch
  silenceMs?: number
}

/** Everything is said here, so that no setting of the machine changes where a request goes or what is written down. */
export const connect = ({
  key,
  endpoint,
  fetch: send = fetch,
  silenceMs = SILENCE_MS,
}: Where): Anthropic =>
  new Anthropic({
    apiKey: key,
    baseURL: endpoint,
    // Others who speak this API look for the key under its older name.
    ...(!isAnthropic({ api: "anthropic", endpoint }) && {
      defaultHeaders: { "x-api-key": key },
    }),
    fetch: send,
    // An address that sends the request on could send the key along.
    fetchOptions: { redirect: "error" },
    timeout: silenceMs,
    streamIdleTimeout: silenceMs,
    // `turn.ts` tries again.
    maxRetries: 0,
    openTelemetry: false,
    logLevel: "off",
  })

export function askAnthropic({
  model,
  effort,
  thinks,
  ...where
}: Where & Pick<Provider, "model" | "effort"> & { thinks: boolean }): AskModel {
  const client = connect(where)
  // For the length of a turn: each answer with tool calls, by the id of the first one.
  const kept = new Map<string, Anthropic.ContentBlock[]>()

  const askOnce = async (
    request: CompletionRequest,
    { text, thinking, signal }: Parameters<AskModel>[1],
    begins: () => void
  ): Promise<Anthropic.Message> => {
    const { system, messages } = conversation(request.messages, kept)
    const stream = client.messages.stream(
      {
        model,
        max_tokens: request.max_output_tokens ?? 4_000,
        ...(system.length > 0 && { system }),
        messages,
        ...(request.tools?.length && {
          tools: request.tools.map(({ name, description, input_schema }) => ({
            name,
            description,
            input_schema: input_schema as Anthropic.Tool.InputSchema,
          })),
        }),
        ...(thinks && {
          thinking: {
            type: "adaptive",
            // Some models leave the words out unless asked. Others who speak this API may not know the field.
            ...(thinking &&
              isAnthropic({ api: "anthropic", endpoint: where.endpoint }) && {
                display: "summarized",
              }),
          },
        }),
        ...(effort !== null && { output_config: { effort } }),
      },
      { signal }
    )
    stream.on("connect", begins)
    stream.on("text", text)
    if (thinking) stream.on("thinking", (piece) => thinking(piece))
    return stream.finalMessage()
  }

  return async (request, on) => {
    // A refusal costs nothing. An answer that began and broke off does.
    let hasBegun = false
    const begins = (): void => {
      hasBegun = true
    }
    try {
      const answer = await askOnce(request, on, begins).catch(
        (error: unknown) => {
          // The thoughts no longer fit when Stella has shortened the turn. It goes on without them.
          if (!(error instanceof Anthropic.BadRequestError) || kept.size === 0)
            throw error
          kept.clear()
          return askOnce(request, on, begins)
        }
      )
      const read = readAnswer(answer, model)
      const [first] = read.tool_calls
      if (first) kept.set(first.call_id, answer.content)
      return read
    } catch (error) {
      if (error instanceof ModelError) throw error
      on.signal.throwIfAborted()
      throw problemOf(error, { model, key: where.key, hasBegun })
    }
  }
}

function readAnswer(
  { content, stop_reason: stop, usage }: Anthropic.Message,
  model: string
): ModelAnswer {
  const intoCache = usage.cache_creation_input_tokens ?? 0
  const cached = usage.cache_read_input_tokens ?? 0
  const costUsd = costOf(model, {
    read: usage.input_tokens,
    cached,
    intoCache,
    written: usage.output_tokens,
  })
  const fails = (words: string, kind: ModelError["kind"]): ModelError =>
    new ModelError(`${model} ${words}`, kind, { cost: costUsd })

  if (stop === "refusal")
    throw fails("declined to answer this. Ask in another way.", "request")
  if (stop === "model_context_window_exceeded")
    throw fails(
      "cannot take more in. Start a new conversation, or ask for less at once.",
      "request"
    )
  const text = content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
  const calls = content.flatMap((block) =>
    block.type === "tool_use"
      ? [{ call_id: block.id, name: block.name, input: block.input }]
      : []
  )
  // The input of a call that was cut off can look whole.
  if (calls.length > 0 && stop !== "tool_use")
    throw fails("broke off in the middle of a tool call.", "unfit")
  if (text.trim() === "" && calls.length === 0)
    throw fails("said nothing.", "unfit")
  return {
    text,
    tool_calls: calls,
    finish_reason:
      calls.length > 0
        ? "tool_calls"
        : stop === "max_tokens"
          ? "length"
          : "stop",
    model,
    costUsd,
    usage: {
      input_tokens: usage.input_tokens + intoCache,
      output_tokens: usage.output_tokens,
      cached_input_tokens: cached,
      reported: true,
    },
  }
}

export function problemOf(
  error: unknown,
  { model, key, hasBegun }: { model: string; key: string; hasBegun: boolean }
): ModelError {
  if (error instanceof Anthropic.APIConnectionTimeoutError)
    return new ModelError(`${model} took too long.`, "down", { cost: null })
  const cost = hasBegun ? null : 0
  if (error instanceof Anthropic.APIError && error.status !== undefined) {
    const { status, headers, apiMessage, message } = error as InstanceType<
      typeof Anthropic.APIError
    >
    const said = apiMessage ?? message
    return new ModelError(
      `${model} answered ${status}: ${saidWithout(key, said)}`,
      refusalKind(status ?? 0, said),
      { cost, waitMs: waitFrom(headers) }
    )
  }
  // Nothing of the error itself: it can hold the request, and with it the key.
  return new ModelError(`The connection to ${model} broke.`, "down", { cost })
}

const FOR_THE_CACHE = { type: "ephemeral" } as const
const CUT_OFF = "[ktrader: The beginning of this conversation is left out.]"

/** The rules, and what was said since. Both ends are marked, so that what is before them is read from the cache next time. */
function conversation(
  all: readonly Message[],
  kept: ReadonlyMap<string, Anthropic.ContentBlock[]>
): {
  system: Anthropic.TextBlockParam[]
  messages: Anthropic.MessageParam[]
} {
  const rules = all.findIndex(({ role }) => role !== "system")
  const start = rules === -1 ? all.length : rules
  const system = all
    .slice(0, start)
    .map(({ content = "" }): Anthropic.TextBlockParam => ({
      type: "text",
      text: content,
    }))
  const lastRule = system.at(-1)
  if (lastRule) lastRule.cache_control = FOR_THE_CACHE

  const messages = all.slice(start).map((one) => messageFor(one, kept))
  // The person speaks first here. The oldest words of a long conversation are not sent along.
  if (messages[0]?.role === "assistant")
    messages.unshift({ role: "user", content: CUT_OFF })
  const last = messages.at(-1)
  if (last?.role === "user") {
    const blocks: Anthropic.ContentBlockParam[] =
      typeof last.content === "string"
        ? [{ type: "text", text: last.content }]
        : last.content
    const end = blocks.at(-1)
    if (end?.type === "text" || end?.type === "tool_result")
      end.cache_control = FOR_THE_CACHE
    last.content = blocks
  }
  return { system, messages }
}

function messageFor(
  {
    role,
    content = "",
    tool_calls: calls = [],
    tool_results: results,
  }: Message,
  kept: ReadonlyMap<string, Anthropic.ContentBlock[]>
): Anthropic.MessageParam {
  if (role === "tool")
    return {
      role: "user",
      content: (results ?? []).map(({ call_id, output }) => ({
        type: "tool_result",
        tool_use_id: call_id,
        content: toolWords(output),
        ...("error" in output && { is_error: true }),
      })),
    }
  if (role !== "assistant") return { role: "user", content }
  const [first] = calls
  if (!first) return { role, content }
  return {
    role,
    content: kept.get(first.call_id) ?? [
      ...(content.trim() === ""
        ? []
        : [{ type: "text" as const, text: content }]),
      ...calls.map(({ call_id, name, input }) => ({
        type: "tool_use" as const,
        id: call_id,
        name,
        input,
      })),
    ],
  }
}

/** Every model that a key of Anthropic opens, the newest first. */
export async function listClaudes(
  where: Omit<Where, "endpoint"> & { endpoint: string }
): Promise<Claude[]> {
  const found: Claude[] = []
  for await (const { id, display_name, created_at, capabilities } of connect(
    where
  ).models.list({ limit: 1_000 })) {
    const { effort, thinking } = capabilities ?? {}
    found.push({
      id,
      name: display_name,
      createdTs: Date.parse(created_at),
      efforts: effort?.supported ? effortsOf(effort) : [],
      thinks: thinking?.types.adaptive.supported ?? false,
    })
  }
  return found.sort((a, b) => b.createdTs - a.createdTs)
}

const effortsOf = (
  known: Readonly<Record<Effort, { supported: boolean } | null>>
): Effort[] => EFFORTS.filter((effort) => known[effort]?.supported)
