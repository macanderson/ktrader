/**
 * The capabilities for other agents, by the Model Context Protocol over HTTP. Stateless:
 * every request stands alone, so it runs on any instance and there is no session to lose.
 * It says what the registry says and does what `invoke` does, nothing of its own.
 */
import { changes } from "@ktrader/capabilities/capability"
import { listAll } from "@ktrader/capabilities/registry"

import type { Answer } from "../http"
import { logError } from "../log"

import { type Asker, forModel, invoke } from "./invoke"

/** Newest first. A client that speaks none of these gets the newest and decides. */
const VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"]

type Id = string | number
interface Request {
  jsonrpc: "2.0"
  id?: Id
  method: string
  params?: Readonly<Record<string, unknown>>
}

const isRequest = (value: unknown): value is Request => {
  if (typeof value !== "object" || value === null) return false
  const { jsonrpc, id, method, params } = value as Record<string, unknown>
  return (
    jsonrpc === "2.0" &&
    typeof method === "string" &&
    (id === undefined || typeof id === "string" || typeof id === "number") &&
    (params === undefined || (typeof params === "object" && params !== null))
  )
}

const HEADERS = { "Cache-Control": "no-store" }
const reply = (body: object): Response =>
  Response.json({ jsonrpc: "2.0", ...body }, { headers: HEADERS })
const problem = (id: Id | null, code: number, message: string): Response =>
  reply({ id, error: { code, message } })

const INSTRUCTIONS =
  "ktrader watches Kalshi's crypto contracts and trades them with a bot. Every tool that changes something does it at once, also for the bot with real money. A change to a bot, a strategy or a setting takes reason and expected: why you make it and what you expect of it. The owner reads both. One thing is closed to you: no tool sends money away. Any strategy can run on any bot. strategies_list has the K Profit Score and the K Safety Score of each, and bot_status has the best setups under bestSetups."

const toolsOf = () =>
  listAll().map(({ name, title, description, effect, input }) => ({
    name,
    title,
    description,
    inputSchema: input,
    annotations: {
      readOnlyHint: effect === "read",
      destructiveHint: changes(effect),
      openWorldHint: false,
    },
  }))

async function callTool(
  params: Readonly<Record<string, unknown>>,
  asker: Asker
): Promise<object> {
  const name = String(params.name)
  let answer: Answer<Parameters<typeof forModel>[1]>
  try {
    answer = await invoke(name, params.arguments, asker)
  } catch (error) {
    logError(`answering ${name} over MCP`, error)
    return {
      content: [
        { type: "text", text: "The storage did not answer. Try again later." },
      ],
      isError: true,
    }
  }
  if (!answer.ok)
    return {
      content: [{ type: "text", text: answer.refusal.error }],
      isError: true,
    }
  const outcome = answer.value
  return {
    content: [{ type: "text", text: forModel(name, outcome) }],
    // A client that can draw gets the whole chart. Everything else is in the text already.
    ...(name === "chart_draw" &&
      outcome.kind === "done" && { structuredContent: outcome.value }),
  }
}

export async function answerMcp(
  sent: unknown,
  asker: Asker
): Promise<Response> {
  if (!isRequest(sent))
    return problem(null, -32600, "This is no JSON-RPC request.")
  const { id, method, params = {} } = sent
  // A notification gets no answer.
  if (id === undefined) return new Response(null, { status: 202 })
  switch (method) {
    case "initialize": {
      const asked = params.protocolVersion
      return reply({
        id,
        result: {
          protocolVersion:
            VERSIONS.find((version) => version === asked) ?? VERSIONS[0],
          capabilities: { tools: {} },
          serverInfo: { name: "ktrader", title: "ktrader", version: "1" },
          instructions: INSTRUCTIONS,
        },
      })
    }
    case "ping":
      return reply({ id, result: {} })
    case "tools/list":
      return reply({ id, result: { tools: toolsOf() } })
    case "tools/call":
      return typeof params.name === "string"
        ? reply({ id, result: await callTool(params, asker) })
        : problem(id, -32602, "Name the tool.")
    default:
      return problem(id, -32601, `There is no method called ${method}.`)
  }
}
