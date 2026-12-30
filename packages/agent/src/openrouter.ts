/**
 * One streamed answer from one model on OpenRouter, in Stella's words.
 *
 * Only providers that do not keep or train on what they are sent may answer
 * (`data_collection`), and only those that know tools (`require_parameters`).
 */
import { saidWithout } from "./refusal"
import { readEvents } from "./sse"
import type { CompletionRequest, CompletionResult, ToolCall } from "./wire"

/** The model did not answer, or not with something that can be used. Another one may. */
export class ModelError extends Error {
  override readonly name = "ModelError"
  constructor(
    message: string,
    readonly kind:
      | "key" // The key is refused or has no credit left. No other model helps.
      | "down" // This model cannot answer now.
      | "unfit" = "down", // It answered and the answer makes no sense.
    /** What the failed answer cost. */
    readonly cost = 0
  ) {
    super(message)
  }
}

/** A thought that some models need to get back with the tool calls that followed it. */
type Thoughts = Record<string, unknown>[]

export interface AskModel {
  (
    model: string,
    request: CompletionRequest,
    on: { text: (piece: string) => void; signal: AbortSignal }
  ): Promise<CompletionResult>
}

/** No model may think longer than this before its first word, or between two. */
const SILENCE_MS = 45_000

export function openRouter({
  key,
  fetch: send = fetch,
  silenceMs = SILENCE_MS,
}: {
  key: string
  fetch?: typeof fetch
  silenceMs?: number
}): AskModel {
  // For the length of a turn: by the id of the first tool call, and who thought it.
  const kept = new Map<string, { model: string; thoughts: Thoughts }>()

  return async (model, request, { text: onText, signal }) => {
    const silence = new AbortController()
    let timer = setTimeout(() => silence.abort(), silenceMs)
    const heard = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => silence.abort(), silenceMs)
    }
    try {
      const answer = await send(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          method: "POST",
          headers: {
            authorization: `Bearer ${key}`,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model,
            stream: true,
            usage: { include: true },
            provider: { data_collection: "deny", require_parameters: true },
            max_tokens: request.max_output_tokens ?? 4_000,
            messages: messagesFor(model, request, kept),
            ...(request.tools?.length && {
              tools: request.tools.map(
                ({ name, description, input_schema }) => ({
                  type: "function",
                  function: { name, description, parameters: input_schema },
                })
              ),
            }),
          }),
          signal: AbortSignal.any([signal, silence.signal]),
        }
      )
      if (!answer.ok || !answer.body) {
        const said = await answer.text().catch(() => "")
        throw new ModelError(
          `${model} answered ${answer.status}: ${saidWithout(key, said)}`,
          answer.status === 401 || answer.status === 402 ? "key" : "down"
        )
      }
      return await readAnswer(answer.body, model, { key, onText, heard, kept })
    } catch (error) {
      if (error instanceof ModelError) throw error
      signal.throwIfAborted()
      throw new ModelError(
        silence.signal.aborted
          ? `${model} took too long.`
          : `The connection to ${model} broke.`
      )
    } finally {
      clearTimeout(timer)
    }
  }
}

interface Chunk {
  error?: { message?: string; code?: unknown }
  choices?: {
    finish_reason?: string | null
    delta?: {
      content?: string | null
      reasoning_details?: Thoughts | null
      tool_calls?:
        | {
            index?: number
            id?: string | null
            function?: { name?: string | null; arguments?: string | null }
          }[]
        | null
    }
  }[]
  usage?: {
    prompt_tokens?: number
    completion_tokens?: number
    cost?: number
    prompt_tokens_details?: { cached_tokens?: number } | null
  } | null
}

async function readAnswer(
  body: ReadableStream<Uint8Array>,
  model: string,
  {
    key,
    onText,
    heard,
    kept,
  }: {
    key: string
    onText: (piece: string) => void
    heard: () => void
    kept: Map<string, { model: string; thoughts: Thoughts }>
  }
): Promise<CompletionResult> {
  let text = ""
  let finish: string | null = null
  let usage: Chunk["usage"] = null
  const calls = new Map<number, { id: string; name: string; json: string }>()
  const thoughts: Thoughts = []

  for await (const { data } of readEvents(body)) {
    heard()
    if (data === "[DONE]") break
    const chunk = JSON.parse(data) as Chunk
    if (chunk.error)
      throw new ModelError(
        `${model}: ${saidWithout(key, chunk.error.message ?? "failed")}`
      )
    usage = chunk.usage ?? usage
    const [choice] = chunk.choices ?? []
    finish = choice?.finish_reason ?? finish
    const {
      content,
      tool_calls: pieces,
      reasoning_details: more,
    } = choice?.delta ?? {}
    if (content) {
      text += content
      onText(content)
    }
    for (const piece of more ?? []) addThought(thoughts, piece)
    for (const piece of pieces ?? []) {
      const at = piece.index ?? 0
      const call = calls.get(at) ?? { id: "", name: "", json: "" }
      call.id ||= piece.id ?? ""
      call.name ||= piece.function?.name ?? ""
      call.json += piece.function?.arguments ?? ""
      calls.set(at, call)
    }
  }

  const cost = usage?.cost ?? 0
  if (finish === null) throw new ModelError(`${model} broke off.`, "down", cost)
  const made = [...calls.values()].map(({ id, name, json }): ToolCall => {
    const input = objectFrom(json)
    if (!id || !name || input === null)
      throw new ModelError(
        `${model} called a tool in a broken way.`,
        "unfit",
        cost
      )
    return { call_id: id, name, input }
  })
  if (text.trim() === "" && made.length === 0)
    throw new ModelError(`${model} said nothing.`, "unfit", cost)
  const [first] = made
  if (first && thoughts.length > 0) kept.set(first.call_id, { model, thoughts })

  const all = usage?.prompt_tokens ?? 0
  const cached = Math.min(usage?.prompt_tokens_details?.cached_tokens ?? 0, all)
  return {
    text,
    tool_calls: made,
    finish_reason:
      made.length > 0
        ? "tool_calls"
        : finish === "length" || finish === "content_filter"
          ? finish
          : "stop",
    model,
    cost_usd: cost,
    usage: {
      input_tokens: all - cached,
      output_tokens: usage?.completion_tokens ?? 0,
      cached_input_tokens: cached,
      reported: usage !== null,
    },
  }
}

/** The arguments of a call. A tool without any is called with nothing by some models. */
function objectFrom(json: string): object | null {
  if (json.trim() === "") return {}
  try {
    const value: unknown = JSON.parse(json)
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? value
      : null
  } catch {
    return null
  }
}

/** A thought arrives in pieces that share an index. They go back in one. */
function addThought(all: Thoughts, piece: Record<string, unknown>): void {
  const last = all.at(-1)
  if (!last || last.index !== piece.index || last.type !== piece.type) {
    all.push({ ...piece })
    return
  }
  for (const [key, value] of Object.entries(piece))
    last[key] =
      ["text", "summary", "data"].includes(key) &&
      typeof last[key] === "string" &&
      typeof value === "string"
        ? last[key] + value
        : (value ?? last[key])
}

function messagesFor(
  model: string,
  { messages }: CompletionRequest,
  kept: ReadonlyMap<string, { model: string; thoughts: Thoughts }>
): object[] {
  return messages.flatMap((message): object[] => {
    const {
      role,
      content = "",
      tool_calls: calls,
      tool_results: results,
    } = message
    if (role === "tool")
      return (results ?? []).map(({ call_id, output }) => ({
        role,
        tool_call_id: call_id,
        content:
          "ok" in output
            ? output.ok.content
            : `Failed: ${output.error.message}`,
      }))
    // The rules and the tools in front of them are the same in every turn, so they are cached.
    if (role === "system")
      return [
        {
          role,
          content: [
            {
              type: "text",
              text: content,
              cache_control: { type: "ephemeral" },
            },
          ],
        },
      ]
    if (role === "assistant" && calls?.length) {
      const memory = kept.get(calls[0]?.call_id ?? "")
      return [
        {
          role,
          content: content || null,
          tool_calls: calls.map(({ call_id, name, input }) => ({
            id: call_id,
            type: "function",
            function: { name, arguments: JSON.stringify(input) },
          })),
          // Another model cannot read them.
          ...(memory?.model === model && {
            reasoning_details: memory.thoughts,
          }),
        },
      ]
    }
    return [{ role, content }]
  })
}
