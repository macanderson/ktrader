/**
 * How often somebody may try something. One small interface, and two places to
 * count: this process, and the document store that all processes share. Server
 * only.
 */
import { createHash } from "node:crypto"
import { isIP } from "node:net"

import { updateDocument, jsonDocument } from "@ktrader/db/documents"
import type { DocumentStore } from "@ktrader/db"
import { isMoment, isText, listOf, shape } from "@ktrader/db/check"

import { forwardedAddress } from "./forwarded"

export type Taken =
  | { ok: true }
  /** Too many. `waitMs` is how long until the next try counts again. */
  | { ok: false; waitMs: number }

export interface Limiter {
  /** Counts one try. A try that is refused is not counted. */
  take(who: string): Promise<Taken>
  /** Takes back the newest try, for one that turned out to be right. */
  giveBack(who: string): Promise<void>
}

export interface LimitRule {
  /** So many tries... */
  most: number
  /** ...within so many milliseconds. */
  withinMs: number
  now(): number
}

/** When somebody tried, oldest first. */
type Times = readonly number[]

const recent = (times: Times, { withinMs, now }: LimitRule): Times => {
  const from = now() - withinMs
  return times.filter((at) => at > from)
}

/** One more try: the times with it, or how long to wait. */
function oneMore(
  times: Times,
  rule: LimitRule
): { times: Times; taken: Taken } {
  const now = rule.now()
  const counted = recent(times, rule)
  if (counted.length < rule.most)
    return { times: [...counted, now], taken: { ok: true } }
  const oldest = counted[counted.length - rule.most] ?? now
  return {
    times: counted,
    taken: { ok: false, waitMs: Math.max(1, oldest + rule.withinMs - now) },
  }
}

/** Above this many names, those without a recent try are dropped. */
const MANY_NAMES = 1_000

/** Counts in this process. For tests, and for what need not be exact. */
export function memoryLimiter(rule: LimitRule): Limiter {
  const tries = new Map<string, Times>()

  function tidy(): void {
    if (tries.size < MANY_NAMES) return
    for (const [who, times] of tries)
      if (recent(times, rule).length === 0) tries.delete(who)
  }

  return {
    take(who) {
      tidy()
      const { times, taken } = oneMore(tries.get(who) ?? [], rule)
      tries.set(who, times)
      return Promise.resolve(taken)
    },
    giveBack(who) {
      tries.set(who, (tries.get(who) ?? []).slice(0, -1))
      return Promise.resolve()
    },
  }
}

interface Tries {
  tries: { who: string; times: number[] }[]
}

const isTries = shape<Tries>({
  tries: listOf(
    shape<Tries["tries"][number]>({ who: isText, times: listOf(isMoment) })
  ),
})

/**
 * Counts in the document store, so that every process of a deployment sees the
 * same number. Names are kept as hashes, spread over 256 small documents, and
 * whoever has not tried lately is dropped with the next write. When the store
 * does not answer, this process counts alone.
 */
export function sharedLimiter({
  name,
  store,
  ...rule
}: LimitRule & {
  /** What is limited: a folder under `limits/`. */
  name: string
  store(): DocumentStore
}): Limiter {
  const alone = memoryLimiter(rule)

  /** Changes the times of one name. `next` answers null to leave them as they are. */
  async function change(
    who: string,
    next: (times: Times) => Times | null
  ): Promise<void> {
    const hash = createHash("sha256").update(who).digest("hex")
    const document = jsonDocument(
      `limits/${name}/${hash.slice(0, 2)}.json`,
      (saved) => (isTries(saved) ? saved : null)
    )
    await updateDocument(store(), document, (saved) => {
      const all = saved?.tries ?? []
      const times = next(all.find((one) => one.who === hash)?.times ?? [])
      if (times === null) return null
      const others = all
        .filter((one) => one.who !== hash)
        .map((one) => ({ ...one, times: [...recent(one.times, rule)] }))
      return {
        tries: [...others, { who: hash, times: [...times] }].filter(
          (one) => one.times.length > 0
        ),
      }
    })
  }

  return {
    async take(who) {
      let answer: Taken = { ok: true }
      try {
        await change(who, (before) => {
          const { times, taken } = oneMore(before, rule)
          answer = taken
          return taken.ok ? times : null
        })
        return answer
      } catch {
        return alone.take(who)
      }
    },
    async giveBack(who) {
      try {
        await change(who, (times) => times.slice(0, -1))
      } catch {
        await alone.giveBack(who)
      }
    },
  }
}

const HEXTETS_OF_A_HOME = 4

/** One home or office has a whole block of IPv6 addresses, so the block counts as one. */
function blockOf(address: string): string {
  if (!address.includes(":") || address.includes(".")) return address
  const [before = "", after] = address.toLowerCase().split("::")
  const head = before === "" ? [] : before.split(":")
  const tail = after === undefined || after === "" ? [] : after.split(":")
  const gap = after === undefined ? 0 : 8 - head.length - tail.length
  return [...head, ...Array<string>(Math.max(0, gap)).fill("0"), ...tail]
    .slice(0, HEXTETS_OF_A_HOME)
    .map((part) => part.replace(/^0+(?=.)/, ""))
    .join(":")
}

/** One entry of `x-forwarded-for`. A load balancer can be set to add the port. */
function addressIn(entry: string): string | null {
  const text = entry.trim()
  if (isIP(text) !== 0) return text
  const [, v6, v4] = /^(?:\[(.+)\]|([\d.]+)):\d+$/.exec(text) ?? []
  const address = v6 ?? v4 ?? ""
  return isIP(address) === 0 ? null : address
}

/**
 * The network address a request comes from, from the one who cannot be fooled:
 *
 * - On Vercel, Vercel: it overwrites what a visitor sends in these headers.
 * - On our server, Vercel again when it passes a request on and proves it: `forwarded.ts`.
 * - Otherwise AWS's load balancer, once `KTRADER_BALANCER` is `on`: it adds the address
 *   that it saw at the end of `x-forwarded-for`. What stands before that, a visitor can
 *   have written. Set it only where every request comes through the balancer.
 * - Anywhere else a visitor could write anything there, so all requests count as one.
 */
export function networkAddressOf(
  headers: Headers,
  onVercel = Boolean(process.env.VERCEL),
  env: Readonly<Record<string, string | undefined>> = process.env
): string {
  if (onVercel) {
    const said =
      headers.get("x-real-ip") ?? headers.get("x-forwarded-for")?.split(",")[0]
    return blockOf(said?.trim() || "unknown")
  }
  const passedOn = forwardedAddress(headers, env)
  if (passedOn !== null) return blockOf(passedOn)
  if (env.KTRADER_BALANCER !== "on") return "here"
  const last = headers.get("x-forwarded-for")?.split(",").at(-1) ?? ""
  return blockOf(addressIn(last) ?? "unknown")
}
