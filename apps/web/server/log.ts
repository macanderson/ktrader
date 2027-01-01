/**
 * The log of the server: one line of JSON for every error that a person only
 * sees as "try again in a moment". Without it a wrong password, a schema that
 * does not fit and a store that is down all look the same afterwards.
 *
 * A line holds no setting's value, nothing of what was sent and no address
 * behind its question mark. `docs/architecture.md` says where to read the lines.
 */
import { AsyncLocalStorage } from "node:async_hooks"

import { toJson, withoutSecrets } from "./secrets"

/** The request that a line belongs to. */
export interface Where {
  /** The path of the address, such as "/api/bot". Never what follows the question mark. */
  route: string
  method: string
  /** The name that Vercel, or AWS's load balancer, gave the request. Null without either. */
  requestId: string | null
}

/** Vercel's header, then the load balancer's. A request that Vercel passes on has both. */
const REQUEST_IDS = ["x-vercel-id", "x-amzn-trace-id"]
/** A visitor can send either header to a server that nothing stands in front of. */
const LONGEST_REQUEST_ID = 200
/** Longer messages are cut. Nobody reads a whole query in a log. */
const LONGEST_MESSAGE = 1_000
/** An error can name another as its cause, and that one the next. */
const MOST_CAUSES = 5

const current = new AsyncLocalStorage<Where>()

/** Every error that `work` logs, however deep, names this request. */
export const inRequest = <T>(where: Where, work: () => T): T =>
  current.run(where, work)

export const pathOf = (address: string): string =>
  address.split(/[?#]/, 1)[0] ?? ""

export const requestIdOf = (headers: Pick<Headers, "get">): string | null =>
  REQUEST_IDS.map((name) => headers.get(name))
    .find((id) => id !== null)
    ?.slice(0, LONGEST_REQUEST_ID) ?? null

export const whereOf = (request: Request): Where => ({
  route: new URL(request.url).pathname,
  method: request.method,
  requestId: requestIdOf(request.headers),
})

/**
 * Writes one line about a change that an account may not make. The list of
 * commands on the Bot page belongs to one account, and nobody else may write
 * into it, so this is where such a request leaves its trace.
 */
export function logRefusal(
  reason: string,
  account: string,
  where: Where | undefined = current.getStore()
): void {
  console.warn(
    toJson({
      event: "request_refused",
      route: where?.route ?? null,
      method: where?.method ?? null,
      requestId: where?.requestId ?? null,
      reason,
      account,
    })
  )
}

/**
 * Writes one line about one use of a capability, whoever asked and whatever came of it, a
 * read and a refusal too, also one that was stopped before the capability (`capabilities/door.ts`). What was sent is not in it. A change also has its entry in the log
 * of changes (`capabilities/store.ts`).
 */
export function logCall(
  call: Readonly<{
    /** Null for a name that there is not: it can be anything that somebody typed. */
    capability: string | null
    via: string
    account: string
    /** `done`, the word of the refusal, or `failed` when something broke. */
    outcome: string
  }>
): void {
  console.info(
    toJson({
      event: "capability_called",
      requestId: current.getStore()?.requestId ?? null,
      ...call,
    })
  )
}

interface Cause {
  name: string
  message: string
  /** What Postgres, Node or a store calls it, such as "28P01" for a wrong password. */
  code?: string | number
}

/** Postgres's codes for a value it cannot use. Its message then quotes the value. */
const IS_ABOUT_A_VALUE = /^22/

function messageOf({ message }: Error, code: unknown): string {
  // Drizzle adds the values of a query to its message. They can be somebody's data.
  const known = message.startsWith("Failed query:")
    ? (message.split("\nparams:", 1)[0] ?? "")
    : message
  const own =
    typeof code === "string" && IS_ABOUT_A_VALUE.test(code)
      ? known.replace(/".*"/s, '"[value]"')
      : known
  // Hidden first: a secret that is cut in half would no longer be found.
  return withoutSecrets(own).slice(0, LONGEST_MESSAGE)
}

/** The error and what caused it, outermost first. */
function causesOf(error: unknown): Cause[] {
  const causes: Cause[] = []
  let next = error
  while (next instanceof Error && causes.length < MOST_CAUSES) {
    const { code } = next as { code?: unknown }
    causes.push({
      name: next.name,
      message: messageOf(next, code),
      ...((typeof code === "string" || typeof code === "number") && { code }),
    })
    next = next.cause
  }
  if (causes.length === 0)
    causes.push({
      name: typeof error,
      message:
        typeof error === "string"
          ? withoutSecrets(error).slice(0, LONGEST_MESSAGE)
          : "Something that is not an error was thrown.",
    })
  return causes
}

/**
 * Writes one line about an error.
 *
 * @param doing What the server was doing, in a few plain words.
 * @param where The request. Left out inside `inRequest`, which knows it.
 */
export function logError(
  doing: string,
  error: unknown,
  where: Where | undefined = current.getStore(),
  more: Readonly<Record<string, string | undefined>> = {}
): void {
  console.error(
    toJson({
      event: "request_error",
      route: where?.route ?? null,
      method: where?.method ?? null,
      requestId: where?.requestId ?? null,
      doing,
      causes: causesOf(error),
      ...more,
    })
  )
}
