/**
 * The capabilities for other agents, by the Model Context Protocol over HTTP. Stateless:
 * every request stands alone, so it runs on any instance and there is no session to lose.
 * It says what the registry says and does what `invoke` does, nothing of its own.
 *
 * It speaks two forms of the protocol, as the specification lets a server do:
 * https://modelcontextprotocol.io/specification/2026-07-28/basic/versioning
 * Until 2025-11-25 a client opens with `initialize`. Since 2026-07-28 there is no opening:
 * each request names its version in `_meta`, and repeats it, the method and the tool in headers.
 */
import { changes } from "@ktrader/capabilities/capability"

import { type Answer, NO_ANSWER, type Refusal, type Stopped } from "../http"
import { logError } from "../log"

import { logStopped } from "./door"
import { type Asker, forModel, invoke } from "./invoke"
import { listFor } from "./may-call"

const CURRENT = "2026-07-28"
/** Those with `initialize`, newest first. A client that speaks none of these gets the newest and decides. */
const WITH_OPENING = ["2025-11-25", "2025-06-18", "2025-03-26"]
const VERSIONS = [CURRENT, ...WITH_OPENING]

const META = "io.modelcontextprotocol/"
/** How long a client may keep the list of tools. Only an update of ktrader changes it. */
const KEEP = { ttlMs: 300_000, cacheScope: "private" }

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
const reply = (body: object, status = 200): Response =>
  Response.json({ jsonrpc: "2.0", ...body }, { status, headers: HEADERS })
const problem = (
  id: Id | null,
  code: number,
  message: string,
  status = 200,
  data?: object
): Response =>
  reply({ id, error: { code, message, ...(data && { data }) } }, status)

const SERVER = { name: "ktrader", title: "ktrader", version: "1" }
const CAPABLE_OF = { tools: {} }

const INSTRUCTIONS =
  "ktrader watches Kalshi's crypto contracts and trades them with a bot. Every tool that changes something does it at once, also for the bot with real money. A change to a bot, a strategy or a setting takes reason and expected: why you make it and what you expect of it. The owner reads both. One thing is closed to you: no tool sends money away. Any strategy can run on any bot. strategies_list has the K Profit Score and the K Safety Score of each, and bot_status has the best setups under bestSetups."

const toolsOf = (asker: Asker) =>
  listFor(asker).map(({ name, title, description, effect, input }) => ({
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

/** The body that the same refusal has over HTTP (`refuse` in `server/http.ts`), for the model and for the program. */
const refused = (refusal: Refusal): object => ({
  content: [{ type: "text", text: JSON.stringify(refusal) }],
  structuredContent: refusal,
  isError: true,
})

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
    return refused(NO_ANSWER)
  }
  if (!answer.ok) return refused(answer.refusal)
  const outcome = answer.value
  return {
    content: [{ type: "text", text: forModel(name, outcome) }],
    // A client that can draw gets the whole chart. Everything else is in the text already.
    ...(name === "chart_draw" &&
      outcome.kind === "done" && { structuredContent: outcome.value }),
  }
}

const BASE64 = /^=\?base64\?(.*)\?=$/
/** A header's value. One that plain letters cannot carry comes in base64. */
function headerOf(headers: Headers, name: string): string | null {
  const value = headers.get(name)
  const encoded = value && BASE64.exec(value)?.[1]
  return encoded ? Buffer.from(encoded, "base64").toString("utf8") : value
}

/** What is wrong with a request of the form without an opening. Null when nothing is. */
function formProblem(
  { id: own, method, params = {} }: Request,
  meta: Readonly<Record<string, unknown>>,
  headers: Headers
): Response | null {
  const id = own ?? null
  const version = meta[`${META}protocolVersion`]
  const missing = ["protocolVersion", "clientCapabilities"].find(
    (name) => meta[META + name] === undefined
  )
  if (missing !== undefined)
    return problem(id, -32602, `_meta lacks ${META}${missing}.`, 400)
  const said = {
    "MCP-Protocol-Version": version,
    "Mcp-Method": method,
    ...(method === "tools/call" && { "Mcp-Name": params.name }),
  }
  for (const [name, value] of Object.entries(said))
    if (headerOf(headers, name) !== value)
      return problem(
        id,
        -32020,
        `The header ${name} does not say what the request says.`,
        400
      )
  return version === CURRENT
    ? null
    : problem(id, -32022, "Unsupported protocol version", 400, {
        supported: VERSIONS,
        requested: version,
      })
}

/** The tool that a request wants to use. Null for any other method. */
const toolOf = (sent: unknown): unknown =>
  isRequest(sent) && sent.method === "tools/call" ? sent.params?.name : null

/** `onStop` of the route. */
export const logMcpStop = ({ reason, viewer, body }: Stopped): void =>
  logStopped(toolOf(body), { viewer, via: "mcp" }, reason)

export async function answerMcp(
  sent: unknown,
  headers: Headers,
  asker: Asker
): Promise<Response> {
  /** A request of the wrong form. It reaches no capability, so its line is written here. */
  const misformed = (answer: Response): Response => {
    logStopped(toolOf(sent), asker, "bad_request")
    return answer
  }
  if (!isRequest(sent))
    return misformed(problem(null, -32600, "This is no JSON-RPC request."))
  const { id, method, params = {} } = sent
  // A notification gets no answer.
  if (id === undefined) return new Response(null, { status: 202 })

  const meta = (params._meta ?? {}) as Readonly<Record<string, unknown>>
  const isCurrent =
    meta[`${META}protocolVersion`] !== undefined ||
    headers.get("mcp-protocol-version") === CURRENT
  const wrong = isCurrent ? formProblem(sent, meta, headers) : null
  if (wrong) return misformed(wrong)

  const result = (value: object): Response =>
    reply({
      id,
      result: isCurrent
        ? {
            resultType: "complete",
            ...value,
            _meta: { [`${META}serverInfo`]: SERVER },
          }
        : value,
    })
  if (method === "tools/list")
    return result({ tools: toolsOf(asker), ...(isCurrent && KEEP) })
  if (method === "tools/call")
    return typeof params.name === "string"
      ? result(await callTool(params, asker))
      : misformed(problem(id, -32602, "Name the tool.", isCurrent ? 400 : 200))
  if (isCurrent && method === "server/discover")
    return result({
      supportedVersions: VERSIONS,
      capabilities: CAPABLE_OF,
      instructions: INSTRUCTIONS,
      ...KEEP,
    })
  if (!isCurrent && method === "initialize")
    return result({
      protocolVersion:
        WITH_OPENING.find((version) => version === params.protocolVersion) ??
        WITH_OPENING[0],
      capabilities: CAPABLE_OF,
      serverInfo: SERVER,
      instructions: INSTRUCTIONS,
    })
  if (!isCurrent && method === "ping") return result({})
  return problem(
    id,
    -32601,
    `There is no method called ${method}.`,
    isCurrent ? 404 : 200
  )
}
