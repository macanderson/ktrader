/**
 * The parts of Stella's HTTP contract that a turn uses. The whole of it is
 * `docs/wire/serveframe.d.ts` in github.com/macanderson/stella. The image that
 * `apps/stella/deploy/engine.sh` starts has to speak this.
 */

export interface ToolCall {
  call_id: string
  name: string
  input: unknown
}
export type ToolOutput =
  { ok: { content: string } } | { error: { message: string } }

export interface Message {
  role: "system" | "user" | "assistant" | "tool"
  content?: string
  tool_calls?: ToolCall[]
  tool_results?: { call_id: string; output: ToolOutput }[]
}

export interface ToolSchema {
  name: string
  description: string
  input_schema: unknown
}

export interface CompletionRequest {
  messages: Message[]
  tools?: ToolSchema[]
  max_output_tokens?: number | null
}

export interface CompletionResult {
  text: string
  tool_calls: ToolCall[]
  finish_reason: "stop" | "length" | "tool_calls" | "content_filter"
  model: string
  cost_usd: number
  usage: {
    input_tokens: number
    output_tokens: number
    cached_input_tokens: number
    reported: boolean
  }
}

export interface TurnRequest {
  provider_id: string
  messages: Message[]
  tools: {
    version: 1
    schema: ToolSchema & { read_only: boolean }
    risk: "low" | "medium"
    requires_approval: false
    provenance: "declared"
    idempotent: boolean
  }[]
  max_steps: number
  reverse_request_timeout_ms: number
  budget: { mode: "enforced"; turn_limit_usd: number }
  engine: { max_output_tokens: number }
}

/** What arrives on the event stream. Frames of any other type are not for us. */
export type Frame = { seq: number } & (
  | {
      type: "provider_request"
      request_id: string
      request: CompletionRequest
    }
  | { type: "tool_request"; request_id: string; name: string; input: unknown }
  | {
      type: "turn_complete"
      outcome:
        | { status: "completed"; text: string }
        | { status: "aborted"; reason: string }
    }
  | { type: "event" | "turn_held" | "turn_released" | "requery_request" }
)
