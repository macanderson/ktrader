/**
 * What the proxy does with a request: let it through, send it to the sign-in
 * page, or refuse it. A pure decision, so every case can be tested.
 *
 * Everything needs a session unless it is on the short list below. A new
 * address is therefore locked without anybody thinking of it.
 */
import { PUBLIC_FILES } from "../public-files"
import type { LockFacts, OwnerRefusal } from "./lock"
import { refusalFor } from "./lock"

export const SIGN_IN_PATH = "/sign-in"
/**
 * The sign-in page for somebody whose session is over although its cookie is still good: they signed out
 * everywhere, or were switched off. Only the storage knows, so the proxy lets this address through.
 */
export const SIGN_IN_AGAIN = "/sign-in?ended=1"
/** The page behind the link of a mail. What is secret stands behind `#`, which no server sees. */
export const SIGN_IN_LINK_PATH = "/sign-in/link"
/** Signing in, and asking whether the session still stands. */
export const SESSION_PATH = "/api/session"
export const SIGN_OUT_PATH = "/api/session/sign-out"
/** Signing in by mail: ask for a link, use it, and type the code that it gave on another device. */
export const ASK_LINK_PATH = "/api/session/email"
export const USE_LINK_PATH = "/api/session/link"
export const USE_CODE_PATH = "/api/session/code"
export const SIGN_OUT_EVERYWHERE_PATH = "/api/session/everywhere"
/** What a stranger may ask. Signing out everywhere takes a session, so it is not among them. */
const SESSION_PATHS: ReadonlySet<string> = new Set([
  SESSION_PATH,
  SIGN_OUT_PATH,
  ASK_LINK_PATH,
  USE_LINK_PATH,
  USE_CODE_PATH,
])
/** How the recorder and the scheduled jobs are doing, which a monitor may also ask for with the jobs' secret. */
export const HEALTH_PATHS: ReadonlySet<string> = new Set([
  "/api/recorder/health",
  "/api/jobs/health",
])

/** All bots in a few numbers, which the widgets of `apps/widget` ask for with a token of their own. */
export const WIDGET_PATH = "/api/bots/summary"

/** Where somebody lands who came with nowhere to go. */
const HOME = "/"

export type RouteClass =
  /** Next's own files and those in `PUBLIC_FILES`. They say nothing about a market. */
  | "static"
  /** The sign-in page. */
  | "sign_in"
  /** The page behind the link of a mail. It opens for everybody, signed in or not. */
  | "sign_in_link"
  /** Signing in and out. */
  | "session"
  /** A scheduled job. It checks `CRON_SECRET` itself, and Vercel calls it without a cookie. */
  | "cron"
  /** A report on health: a session or the jobs' secret. */
  | "health"
  /** What the owner's own programs may ask, the CLI and other agents: a session or their token. */
  | "program"
  /** What the widgets show: a session or their token, and only to read. */
  | "widget"
  /** Any other address under /api. */
  | "api"
  /** Everything else: the pages, the sample gallery, and what does not exist. */
  | "page"

/** One plain name after /api/cron/. Anything encoded or nested is not a job. */
const CRON = /^\/api\/cron\/[a-z0-9-]+$/

/** The capabilities, by HTTP and by MCP. */
const PROGRAM = /^\/api\/(?:mcp|capabilities(?:\/[a-z0-9_]+)?)$/

/** Which rule an address falls under. Only exact, plain addresses are ever let off. */
export function routeClassOf(pathname: string): RouteClass {
  if (pathname.startsWith("/_next/static/") || PUBLIC_FILES.has(pathname))
    return "static"
  if (pathname === SIGN_IN_PATH) return "sign_in"
  if (pathname === SIGN_IN_LINK_PATH) return "sign_in_link"
  if (SESSION_PATHS.has(pathname)) return "session"
  if (CRON.test(pathname)) return "cron"
  if (HEALTH_PATHS.has(pathname)) return "health"
  if (PROGRAM.test(pathname)) return "program"
  if (pathname === WIDGET_PATH) return "widget"
  if (pathname === "/api" || pathname.startsWith("/api/")) return "api"
  return "page"
}

/** Stands in for this site when an address is taken apart. */
const HERE = "https://ktrader.invalid"
const LONGEST_NEXT = 2_000
const SPACE = 0x20
const DELETE = 0x7f

/** A backslash reads as a slash in a browser, and control characters are dropped by it. */
const isUnsafe = (text: string): boolean =>
  text.includes("\\") ||
  Array.from(text).some((letter) => {
    const code = letter.codePointAt(0) ?? 0
    return code < SPACE || code === DELETE
  })

/**
 * Where to go after signing in: what was asked for, if that is a page of this
 * site, and the first page otherwise. Never an address on another site.
 */
export function nextPath(asked: string | null | undefined): string {
  if (typeof asked !== "string" || asked.length > LONGEST_NEXT) return HOME
  if (!asked.startsWith("/") || isUnsafe(asked)) return HOME
  let url: URL
  try {
    url = new URL(asked, HERE)
  } catch {
    return HOME
  }
  if (url.origin !== HERE) return HOME
  const path = `${url.pathname}${url.search}${url.hash}`
  // "/..//elsewhere.example" only shows what it is once the dots are resolved.
  if (path.startsWith("//") || isUnsafe(path)) return HOME
  return routeClassOf(url.pathname) === "page" ? path : HOME
}

/** The address of the sign-in page that leads back to `asked` afterwards. */
export function signInPath(asked: string | null | undefined): string {
  const next = nextPath(asked)
  return next === HOME
    ? SIGN_IN_PATH
    : `${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`
}

export interface Asked {
  pathname: string
  /** With its question mark, or empty. */
  search: string
  method: string
  /** How the app is locked. The key itself is not needed here. */
  lock: LockFacts
  /** Whether the request carries a session that this deployment's key signed. */
  hasSession: boolean
  /** Whether it carries the secret of the scheduled jobs. */
  hasJobSecret: boolean
  /** Whether it carries the token of the owner's own programs. */
  hasAgentToken: boolean
  /** Whether it carries the token of the widgets. */
  hasWidgetToken: boolean
}

export type Decision =
  | { do: "pass" }
  /** Send the browser to this address on this site. */
  | { do: "go"; to: string }
  | { do: "refuse"; status: 401; refusal: OwnerRefusal }

const PASS: Decision = { do: "pass" }
const OPEN_TO_ALL: ReadonlySet<RouteClass> = new Set<RouteClass>([
  "static",
  "session",
  "sign_in_link",
  "cron",
])

export function decide({
  pathname,
  search,
  method,
  lock,
  hasSession,
  hasJobSecret,
  hasAgentToken,
  hasWidgetToken,
}: Asked): Decision {
  const kind = routeClassOf(pathname)
  if (OPEN_TO_ALL.has(kind)) return PASS
  const refusal = refusalFor(lock, hasSession)
  const isReading = method === "GET" || method === "HEAD"
  if (kind === "sign_in") {
    // Nothing to sign in to, or signed in already: on to the page that was asked for.
    const asked = new URLSearchParams(search)
    const isOver = lock.state !== "open" && asked.has("ended")
    return refusal === null && isReading && !isOver
      ? { do: "go", to: nextPath(asked.get("next")) }
      : PASS
  }
  if (refusal === null) return PASS
  if (kind === "health" && hasJobSecret) return PASS
  if (kind === "program" && hasAgentToken) return PASS
  if (kind === "widget" && hasWidgetToken && isReading) return PASS
  if (kind === "page" && isReading)
    return { do: "go", to: signInPath(`${pathname}${search}`) }
  return { do: "refuse", status: 401, refusal }
}
