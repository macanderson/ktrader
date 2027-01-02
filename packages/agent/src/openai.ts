/**
 * A model behind the API that OpenAI made and most providers speak: OpenRouter, OpenAI
 * itself and many more. They differ in a few fields, and `fieldsFor` has all of those.
 */
import {
  type AskModel,
  type ModelAnswer,
  ModelError,
  refusalKind,
  SILENCE_MS,
  toolWords,
  waitFrom,
} from "./answer"
import { isOpenAi, isOpenRouter, type Provider } from "./provider"
import { saidWithout } from "./refusal"
import { readEvents } from "./sse"
import type { CompletionRequest, ToolCall } from "./wire"

/** What a model thought. Some need it back with the tool calls that followed it. */
interface Thoughts {
  /** OpenRouter's way. */
  reasoning_details: Record<string, unknown>[]
  /** The way of DeepSeek and others. */
  reasoning_content: string
}

interface Asked extends Pick<Provider, "endpoint" | "model" | "effort"> {
  key: string
  fetch?: typeof fetch
  silenceMs?: number
}

export function askOpenAi({
  key,
  fetch: send = fetch,
  silenceMs = SILENCE_MS,
  ...provider
}: Asked): AskModel {
  const { endpoint, model } = provider
  // For the length of a turn: by the id of the first tool call.
  const kept = new Map<string, Thoughts>()

  return async (request, { text: onText, thinking: onThought, signal }) => {
    const silence = new AbortController()
    const over = AbortSignal.any([signal, silence.signal])
    let timer = setTimeout(() => silence.abort(), silenceMs)
    const heard = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => silence.abort(), silenceMs)
    }
    // A refusal costs nothing. An answer that began and broke off does.
    let hasBegun = false
    try {
      const answer = await send(`${endpoint}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model,
          stream: true,
          ...fieldsFor(provider, request.max_output_tokens ?? 4_000),
          messages: messagesFor(request, kept, isOpenRouter(provider)),
          ...(request.tools?.length && {
            tools: request.tools.map(({ name, description, input_schema }) => ({
              type: "function",
              function: { name, description, parameters: input_schema },
            })),
          }),
        }),
        // An address that sends the request on could send the key along.
        redirect: "error",
        signal: over,
      })
      if (!answer.ok || !answer.body) {
        const said = wordsIn(await answer.text().catch(() => ""))
        throw new ModelError(
          `${model} answered ${answer.status}: ${saidWithout(key, said)}`,
          refusalKind(answer.status, said),
          { waitMs: waitFrom(answer.headers) }
        )
      }
      hasBegun = true
      return await readAnswer(answer.body, model, {
        key,
        onText,
        onThought,
        heard,
        kept,
        over,
      })
    } catch (error) {
      if (error instanceof ModelError) throw error
      signal.throwIfAborted()
      const wasSilent = silence.signal.aborted
      throw new ModelError(
        wasSilent
          ? `${model} took too long.`
          : `The connection to ${model} broke.`,
        "down",
        { cost: hasBegun || wasSilent ? null : 0 }
      )
    } finally {
      clearTimeout(timer)
    }
  }
}

/** What is said differently from provider to provider. */
function fieldsFor(
  provider: Pick<Provider, "endpoint" | "effort">,
  most: number
): object {
  const { effort } = provider
  if (isOpenRouter(provider))
    return {
      max_tokens: most,
      usage: { include: true },
      // Only providers that do not keep or train on what they are sent, and that know tools.
      provider: { data_collection: "deny", require_parameters: true },
      ...(effort !== null && { reasoning: { effort } }),
    }
  return {
    // OpenAI's thinking models refuse the older name, and most others know only that one.
    [isOpenAi(provider) ? "max_completion_tokens" : "max_tokens"]: most,
    stream_options: { include_usage: true },
    ...(effort !== null && { reasoning_effort: effort }),
  }
}

/** The sentence in a refusal, or all of it when it has another shape. */
export function wordsIn(said: string): string {
  try {
    const { error } = JSON.parse(said) as { error?: { message?: unknown } }
    return typeof error?.message === "string" ? error.message : said
  } catch {
    return said
  }
}

interface Chunk {
  error?: { message?: string; code?: unknown }
  choices?: {
    finish_reason?: string | null
    delta?: {
      content?: string | null
      reasoning_details?: Thoughts["reasoning_details"] | null
      reasoning_content?: string | null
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
    onThought,
    heard,
    kept,
    over,
  }: {
    key: string
    onText: (piece: string) => void
    onThought: ((piece: string) => void) | undefined
    heard: () => void
    kept: Map<string, Thoughts>
    over: AbortSignal
  }
): Promise<ModelAnswer> {
  let text = ""
  let finish: string | null = null
  let usage: Chunk["usage"] = null
  const calls = new Map<number, { id: string; name: string; json: string }>()
  const thoughts: Thoughts = { reasoning_details: [], reasoning_content: "" }

  for await (const { data } of readEvents(body, over)) {
    heard()
    if (data === "[DONE]") break
    const chunk = JSON.parse(data) as Chunk
    usage = chunk.usage ?? usage
    if (chunk.error)
      throw new ModelError(
        `${model}: ${saidWithout(key, chunk.error.message ?? "failed")}`,
        "down",
        { cost: usage?.cost ?? null }
      )
    const [choice] = chunk.choices ?? []
    finish = choice?.finish_reason ?? finish
    const {
      content,
      tool_calls: pieces,
      reasoning_details: more,
      reasoning_content: thought,
    } = choice?.delta ?? {}
    if (content) {
      text += content
      onText(content)
    }
    for (const piece of more ?? [])
      addThought(thoughts.reasoning_details, piece)
    thoughts.reasoning_content += thought ?? ""
    // A provider that sends both says the same thing twice.
    const said = thought || (more ?? []).map(wordsOfThought).join("")
    if (said) onThought?.(said)
    for (const piece of pieces ?? []) {
      const at = piece.index ?? 0
      const call = calls.get(at) ?? { id: "", name: "", json: "" }
      call.id ||= piece.id ?? ""
      call.name ||= piece.function?.name ?? ""
      call.json += piece.function?.arguments ?? ""
      calls.set(at, call)
    }
  }

  const cost = usage?.cost ?? null
  if (finish === null)
    throw new ModelError(`${model} broke off.`, "down", { cost })
  // The input of a call that was cut off can look whole, and none at all is read as {} below.
  if (calls.size > 0 && (finish === "length" || finish === "content_filter"))
    throw new ModelError(
      `${model} broke off in the middle of a tool call.`,
      "unfit",
      { cost }
    )
  const made = [...calls.values()].map(({ id, name, json }): ToolCall => {
    const input = objectFrom(json)
    if (!id || !name || input === null)
      throw new ModelError(`${model} called a tool in a broken way.`, "unfit", {
        cost,
      })
    return { call_id: id, name, input }
  })
  if (text.trim() === "" && made.length === 0)
    throw new ModelError(`${model} said nothing.`, "unfit", { cost })
  const [first] = made
  if (first) kept.set(first.call_id, thoughts)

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
    costUsd: cost,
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

/** What can be read of a thought. An encrypted one has no words. */
const wordsOfThought = ({ text, summary }: Record<string, unknown>): string =>
  typeof text === "string" ? text : typeof summary === "string" ? summary : ""

/** A thought arrives in pieces that share an index. They go back in one. */
function addThought(
  all: Thoughts["reasoning_details"],
  piece: Record<string, unknown>
): void {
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
  { messages }: CompletionRequest,
  kept: ReadonlyMap<string, Thoughts>,
  /** The rules and the tools in front of them are the same in every turn. Only OpenRouter is told so. */
  marksCache: boolean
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
        content: toolWords(output),
      }))
    if (role === "system" && marksCache)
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
      const { reasoning_details: details = [], reasoning_content: thought } =
        kept.get(calls[0]?.call_id ?? "") ?? {}
      return [
        {
          role,
          content: content || null,
          tool_calls: calls.map(({ call_id, name, input }) => ({
            id: call_id,
            type: "function",
            function: { name, arguments: JSON.stringify(input) },
          })),
          ...(details.length > 0 && { reasoning_details: details }),
          ...(thought && { reasoning_content: thought }),
        },
      ]
    }
    return [{ role, content }]
  })
}
