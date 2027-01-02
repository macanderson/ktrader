/**
 * What a page shows, from wherever it is: read here, or asked of the backend when
 * this deployment is a frontend (`BACKEND_URL`). The one place that decides it.
 */
import { cookies } from "next/headers"
import { redirect } from "next/navigation"

import { SAMPLE_COOKIE } from "@/app/journal/sources"
import { requireSessionPage } from "@/app/owner"
import { BACKEND_NAME, backendAddress } from "@/lib/backend/address"
import { SIGN_IN_AGAIN } from "@/lib/owner/gate"
import { ACCESS_KEY_NAME } from "@/lib/owner/lock"
import { SESSION_COOKIE } from "@/lib/owner/session"
import { logError } from "@/server/log"

import { pack, unpack } from "./plain"
import {
  type Asked,
  ASKED,
  PAGES_PATH,
  type ReadingName,
  READINGS,
  type Told,
} from "./readings"

/**
 * Why a frontend has nothing to show. `older`: the backend answers, and its version does not have
 * this page yet. `silent`: everything else, and the log says what.
 */
export type NoReading = "silent" | "older"

/** `ok` is only ever false on a frontend. Show `<NoAnswer why={read.why} />` then. */
export type Read<T> = { ok: true; value: T } | { ok: false; why: NoReading }

/** The backend reads for as long as it takes. After this it is as good as gone. */
const LONGEST_MS = 60_000

/**
 * How often a reading is asked for that the backend does not know. Its two machines change to a
 * new version one after the other (`docs/web-on-aws.md`, "New versions"), and one can be stuck on an
 * older one. The load balancer sends the next request to the other, unless another request came
 * in between.
 */
const TRIES = 4

/** All that the backend needs to know about the visitor. Nothing else of theirs is passed on. */
const PASSED_ON = [SESSION_COOKIE, SAMPLE_COOKIE]

/**
 * The reading `name` for whoever is signed in: anybody else is sent to the sign-in page.
 * Call `await connection()` first.
 */
export async function pageReading<N extends ReadingName>(
  name: N,
  asked: Asked<N>
): Promise<Read<Told<N>>> {
  await requireSessionPage()
  const backend = backendAddress()
  if (backend !== null) {
    const told = await askBackend(backend, name, asked)
    if (told === "over") redirect(SIGN_IN_AGAIN)
    return told
  }
  const { read } = READINGS[name] as unknown as {
    read(asked: Asked<N>): Promise<Told<N>>
  }
  return { ok: true, value: await read(asked) }
}

/** `over`: the backend does not take the session of the visitor any more. */
async function askBackend<N extends ReadingName>(
  backend: string,
  name: N,
  asked: Asked<N>
): Promise<Read<Told<N>> | "over"> {
  const jar = await cookies()
  const url = new URL(`${PAGES_PATH}/${name}`, backend)
  url.searchParams.set(ASKED, pack(asked))
  const signal = AbortSignal.timeout(LONGEST_MS)
  const ask = (): Promise<Response> =>
    fetch(url, {
      cache: "no-store",
      // Nothing of the backend's is somewhere else, and the cookie goes nowhere else.
      redirect: "error",
      // Also what makes each try a request of its own: Next.js answers the same GET of one page only
      // once, unless it has a signal.
      signal,
      headers: {
        Cookie: PASSED_ON.flatMap((one) => {
          const value = jar.get(one)?.value
          return value === undefined ? [] : [`${one}=${value}`]
        }).join("; "),
      },
    })
  const doing = `asking the backend for the reading "${name}"`
  try {
    let answer = await ask()
    let unknown = 0
    while (answer.status === 404 && ++unknown < TRIES) {
      // Read to its end, so that the next request can use the same connection.
      await answer.text()
      answer = await ask()
    }
    if (answer.status === 401) {
      logError(
        doing,
        new Error(
          `The backend refused a session that this deployment accepts. Either it was ended there, with "Sign out everywhere" or by switching the user off, or ${ACCESS_KEY_NAME} is not the same on both sides.`
        )
      )
      return "over"
    }
    if (answer.status === 404) {
      logError(
        doing,
        new Error(
          `The backend answered 404 to ${TRIES} requests. Its version does not have this page yet, or ${BACKEND_NAME} is not the address of ktrader.`
        )
      )
      return { ok: false, why: "older" }
    }
    if (!answer.ok)
      throw new Error(
        `The backend answered ${answer.status}. ${BACKEND_NAME} has to be the address of ktrader.`
      )
    const { told } = unpack(await answer.text()) as { told: Told<N> }
    // The page works, so without this line nobody would hear of a machine that is stuck.
    if (unknown > 0)
      logError(
        doing,
        new Error(
          "One machine of the backend answered 404 and another one had the reading, so one of them runs an older version."
        )
      )
    return { ok: true, value: told }
  } catch (error) {
    logError(doing, error)
    return { ok: false, why: "silent" }
  }
}
