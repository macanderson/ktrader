/**
 * The two doors of the server.
 *
 * The outer one is behind CloudFront. It asks for the token, answers `/sessions` itself and
 * hands `/v1` to stella-serve, the engine of the in-app agent. The inner one is for the
 * sessions, which start and read others with `coding-session`: on this machine only,
 * without a token, and without `/v1` and `/issues`: a session has `gh`.
 *
 * | Request                       | Answer                                         |
 * | ----------------------------- | ---------------------------------------------- |
 * | `GET /healthz`                | 200 while this program and the engine are well |
 * | `GET /sessions`               | `CodingList`                                   |
 * | `POST /sessions`              | `CodingSession`, from a `CodingAsked`          |
 * | `GET /sessions/:id?after=N`   | `CodingRead`                                   |
 * | `POST /sessions/:id/messages` | `CodingSession`, from `{ text }`               |
 * | `GET /sessions/:id?last=N&before=M` | `CodingRead` of its last entries         |
 * | `POST /sessions/:id/stop`     | `CodingSession`                                |
 * | `POST /sessions/:id/remove`   | `{}`. Only at the outer door                   |
 * | `POST /sessions/:id/question` | `CodingSession`, from `{ text }`. Only from the session itself |
 * | `POST /issues`                | `IssueAnswer`, from an `IssueAsked`            |
 */
import { createHash, timingSafeEqual } from "node:crypto"
import {
  createServer,
  type IncomingMessage,
  request as ask,
  type Server,
  type ServerResponse,
} from "node:http"

import { z } from "zod"

import type { CodingAsked } from "@ktrader/agent/sessions"

import { issueAsked, type Issues } from "./issues"
import { Refusal, type Sessions } from "./sessions"

export interface DoorTools {
  sessions: Sessions
  /** Null on the inner door: it asks for none. */
  token: (() => string | null) | null
  /** Null on the inner door: the engine is not behind it. */
  engine: { host: string; port: number } | null
  /** GitHub issues. Null on the inner door. */
  issues: Issues | null
  report: (what: string, error: unknown) => void
  /** CloudFront hangs up on an answer that is silent for longer than 30 seconds. */
  silenceMs?: number
}

const MOST_BYTES = 200_000
const SILENCE_MS = 15_000
const HEALTH_MS = 3_000
/** Longer than CloudFront keeps a connection, or it sends a request into one that just closed. */
const KEEP_MS = 65_000

const id = z.string().regex(/^[a-z0-9]{4,40}$/)
/** No `..`, and nothing that git or a shell would take for an option. */
const gitName = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9_][A-Za-z0-9_./-]*$/)
  .refine((name) => !name.includes(".."))
const asked = z.object({
  repository: gitName.regex(/^[^/]+\/[^/]+$/),
  prompt: z.string().trim().min(1).max(100_000),
  title: z.string().trim().min(1).max(120),
  model: z.string().regex(/^[a-z0-9]+\/[\w~][\w./:~-]*$/),
  effort: z.enum(["low", "medium", "high", "xhigh", "max"]).nullable(),
  base: gitName.nullable(),
}) satisfies z.ZodType<CodingAsked>
const message = z.object({ text: z.string().trim().min(1).max(100_000) })
const question = z.object({ text: z.string().trim().min(1).max(2_000) })
const count = z.coerce.number().int().min(0)

export function openDoor(tools: DoorTools): Server {
  return createServer({ keepAliveTimeout: KEEP_MS }, (request, response) => {
    void answer(tools, request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy()
        return
      }
      const refusal = refusalOf(error)
      if (refusal === null) tools.report("a request", error)
      send(response, refusal?.status ?? 500, {
        error: refusal?.message ?? "Stella's server failed at this request.",
        ...(refusal?.reason !== undefined && { reason: refusal.reason }),
      })
    })
  })
}

async function answer(
  tools: DoorTools,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const { sessions, token, engine, issues } = tools
  const url = new URL(request.url ?? "/", "http://door")
  if (url.pathname === "/healthz") {
    const isWell = engine === null || (await engineIsWell(engine))
    send(response, isWell ? 200 : 503, { ok: isWell })
    return
  }
  if (token) admit(token(), request)
  else keepPagesOut(request)
  if (engine && url.pathname.startsWith("/v1/")) {
    pass(engine, request, response, tools.silenceMs ?? SILENCE_MS)
    return
  }

  if (issues && url.pathname === "/issues" && request.method === "POST") {
    send(
      response,
      200,
      await issues.answer(issueAsked.parse(await bodyOf(request)))
    )
    return
  }

  const [root, one, act, ...more] = url.pathname.slice(1).split("/")
  if (root !== "sessions" || more.length > 0) throw notFound()
  const { method } = request
  if (one === undefined) {
    if (method === "GET") {
      send(response, 200, sessions.list())
      return
    }
    if (method !== "POST") throw notFound()
    const by = request.headers["x-coding-session"]
    send(
      response,
      201,
      sessions.start(
        asked.parse(await bodyOf(request)),
        typeof by === "string" ? by : null
      )
    )
    return
  }
  const which = id.parse(one)
  if (method === "GET" && act === undefined) {
    const given = (name: string): number | undefined =>
      count.optional().parse(url.searchParams.get(name) ?? undefined)
    const last = given("last")
    send(
      response,
      200,
      sessions.read(
        which,
        given("after") ?? 0,
        last ? { last, before: given("before") } : undefined
      )
    )
  } else if (method === "POST" && act === "messages") {
    const { text } = message.parse(await bodyOf(request))
    send(response, 200, await sessions.send(which, text))
  } else if (method === "POST" && act === "stop")
    send(response, 200, sessions.stop(which))
  // No session may delete another one, or itself.
  else if (method === "POST" && act === "remove" && token) {
    await sessions.remove(which)
    send(response, 200, {})
  } else if (
    method === "POST" &&
    act === "question" &&
    request.headers["x-coding-session"] === which
  )
    send(
      response,
      200,
      sessions.question(which, question.parse(await bodyOf(request)).text)
    )
  else throw notFound()
}

const notFound = (): Refusal => new Refusal(404, "There is no such address.")

function refusalOf(error: unknown): Refusal | null {
  if (error instanceof Refusal) return error
  if (error instanceof z.ZodError)
    return new Refusal(
      400,
      error.issues
        .map(({ path, message: said }) => `${path.join(".")}: ${said}`)
        .join(" ")
    )
  return null
}

const hashOf = (text: string): Buffer =>
  createHash("sha256").update(text).digest()

function admit(token: string | null, request: IncomingMessage): void {
  if (token === null)
    throw new Refusal(503, "Stella's server has not read its token yet.")
  const given = /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1]
  if (!given || !timingSafeEqual(hashOf(given), hashOf(token)))
    throw new Refusal(401, "The token is missing or wrong.")
}

/**
 * The door without a token is for programs of this machine. A page in a session's browser could
 * reach it too: with a request to another site, or with a name of its own for 127.0.0.1.
 */
function keepPagesOut({ headers }: IncomingMessage): void {
  if (
    headers.origin !== undefined ||
    !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(headers.host ?? "")
  )
    throw new Refusal(403, "This door is not for web pages.")
}

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  const parts: Buffer[] = []
  let bytes = 0
  for await (const part of request as AsyncIterable<Buffer>) {
    bytes += part.length
    if (bytes > MOST_BYTES) throw new Refusal(413, "That is too long.")
    parts.push(part)
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8"))
  } catch {
    throw new Refusal(400, "The body has to be JSON.")
  }
}

function send(response: ServerResponse, status: number, body: object): void {
  response
    .writeHead(status, {
      "content-type": "application/json",
      "cache-control": "no-store",
    })
    .end(JSON.stringify(body))
}

const engineIsWell = (engine: {
  host: string
  port: number
}): Promise<boolean> =>
  new Promise((resolve) => {
    const asking = ask(
      { ...engine, path: "/healthz", timeout: HEALTH_MS },
      (said) => {
        said.resume()
        resolve(said.statusCode === 200)
      }
    )
    asking.once("timeout", () => asking.destroy())
    asking.once("error", () => {
      resolve(false)
    })
    asking.end()
  })

/**
 * Hands a request on and streams the answer back. An answer in events gets a comment line
 * when it is silent, always between two events. Whoever reads them skips it.
 */
function pass(
  engine: { host: string; port: number },
  request: IncomingMessage,
  response: ServerResponse,
  silenceMs: number
): void {
  const { host: _host, connection: _connection, ...headers } = request.headers
  const asking = ask(
    { ...engine, method: request.method, path: request.url, headers },
    (said) => {
      response.writeHead(said.statusCode ?? 502, said.headers)
      const isEvents =
        said.headers["content-type"]?.startsWith("text/event-stream")
      if (!isEvents) {
        said.pipe(response)
        return
      }
      response.flushHeaders()
      let tail = "\n\n"
      const beat = setInterval(() => {
        if (tail.endsWith("\n\n")) response.write(": still here\n\n")
      }, silenceMs)
      said.on("data", (part: Buffer) => {
        tail = (tail + part.toString("latin1")).slice(-2)
        beat.refresh()
        response.write(part)
      })
      said.once("end", () => response.end())
      said.once("close", () => {
        clearInterval(beat)
        if (!said.complete) response.destroy()
      })
    }
  )
  asking.once("error", () => {
    if (response.headersSent) response.destroy()
    else send(response, 502, { error: "The engine of the agent is not there." })
  })
  response.once("close", () => asking.destroy())
  request.pipe(asking)
}
