import { unstable_doesMiddlewareMatch as proxyRunsFor } from "next/experimental/testing/server"
import { describe, expect, it } from "vitest"

import { config } from "../../proxy"
import type { Asked, Decision, RouteClass } from "./gate"
import {
  ASK_LINK_PATH,
  decide,
  HEALTH_PATHS,
  nextPath,
  routeClassOf,
  SESSION_PATH,
  SIGN_IN_AGAIN,
  SIGN_IN_LINK_PATH,
  SIGN_IN_PATH,
  SIGN_OUT_EVERYWHERE_PATH,
  SIGN_OUT_PATH,
  signInPath,
  USE_CODE_PATH,
  USE_LINK_PATH,
  WIDGET_PATH,
} from "./gate"
import type { LockFacts, LockState } from "./lock"
import { noKey, SIGNED_OUT } from "./lock"

/** Addresses of every kind. The first of each is the plain case. */
const ADDRESSES: Record<RouteClass, string[]> = {
  static: [
    "/_next/static/chunks/main.js",
    "/_next/static/css/app.css",
    "/_next/static/media/font.woff2",
    "/favicon.ico",
    "/icon.svg",
    "/apple-icon.png",
    "/manifest.webmanifest",
    "/icon-192.png",
    "/icon-512.png",
    "/icon-maskable-512.png",
    "/opengraph-image.png",
    "/sw.js",
    "/offline.html",
    "/shortcut-bot.png",
    "/splash/1320x2868.png",
  ],
  sign_in: [SIGN_IN_PATH],
  sign_in_link: [SIGN_IN_LINK_PATH],
  session: [
    SESSION_PATH,
    SIGN_OUT_PATH,
    ASK_LINK_PATH,
    USE_LINK_PATH,
    USE_CODE_PATH,
  ],
  cron: [
    "/api/cron/minute",
    "/api/cron/news",
    "/api/cron/history",
    "/api/cron/archive",
    "/api/cron/record",
    "/api/cron/pack",
  ],
  health: ["/api/recorder/health", "/api/jobs/health"],
  program: ["/api/mcp", "/api/capabilities", "/api/capabilities/bot_status"],
  widget: [WIDGET_PATH],
  api: [
    "/api/bot",
    "/api/bots",
    "/api/bots/run",
    "/api/bots/summary/more",
    "/api/bot/commands",
    "/api/bot/history",
    "/api/bot/activity",
    "/api/bot/report",
    "/api/bot/watch",
    "/api/backtest",
    "/api/backtest/rules",
    "/api/backtest/runs",
    "/api/backtest/runs/abc/result",
    "/api/backtest/shards/set/part",
    "/api/kalshi/check",
    "/api/agent/chat",
    "/api/agent/message",
    "/api/agent/queue",
    "/api/agent/stop",
    "/api/capabilities/bot_start/more",
    "/api/mcp/more",
    SIGN_OUT_EVERYWHERE_PATH,
    "/api/users",
    "/api/start",
    "/api/stream",
    "/api",
    "/api/something-new",
  ],
  page: [
    "/",
    "/levels",
    "/flow",
    "/markets",
    "/backtest",
    "/bot",
    "/bots",
    "/news",
    "/journal",
    "/lab",
    "/lab/changes",
    "/lab/search",
    "/lab/experiments",
    "/lab/experiments/sample-exit-65",
    "/lab/strategies",
    "/lab/strategies/learned-odds",
    "/lab/bench",
    "/lab/gaps",
    "/lab/odds",
    "/shepherd",
    "/strategies",
    "/strategies/learned-odds@13",
    "/kit",
    "/kit/up-down",
    "/a-page-nobody-wrote",
  ],
}

const KINDS = Object.keys(ADDRESSES) as RouteClass[]

/** The three states. Where nobody can sign in, this one is on Vercel. */
const FACTS: Record<LockState, LockFacts> = {
  open: { state: "open" },
  locked: { state: "locked" },
  no_key: { state: "no_key", onVercel: true },
}

const ask = (
  pathname: string,
  {
    lock = "locked",
    ...parts
  }: Partial<Omit<Asked, "lock">> & {
    lock?: LockState
  } = {}
): Decision =>
  decide({
    pathname,
    search: "",
    method: "GET",
    lock: FACTS[lock],
    hasSession: false,
    hasJobSecret: false,
    hasAgentToken: false,
    hasWidgetToken: false,
    ...parts,
  })

const PASS: Decision = { do: "pass" }
const toSignIn = (to: string): Decision => ({ do: "go", to })
const refused = (lock: LockState): Decision => ({
  do: "refuse",
  status: 401,
  refusal: lock === "no_key" ? noKey(true) : SIGNED_OUT,
})

describe("routeClassOf", () => {
  it.each(KINDS)("knows the addresses of kind %s", (kind) => {
    for (const pathname of ADDRESSES[kind])
      expect(routeClassOf(pathname), pathname).toBe(kind)
  })

  it("lets nothing off that only looks like an address on the list", () => {
    const lookalikes: [string, RouteClass][] = [
      ["/_next/static", "page"],
      ["/_next/staticx/main.js", "page"],
      ["/_next/image", "page"],
      ["/_next/data/build/bot.json", "page"],
      ["/static/main.js", "page"],
      ["/favicon.ico/more", "page"],
      ["/icons/icon.svg", "page"],
      ["/splash/", "page"],
      ["/splash/1x1.png", "page"],
      ["/splash/../bot", "page"],
      ["/offline.html/more", "page"],
      ["/bot/sw.js", "page"],
      ["/bot/favicon.ico", "page"],
      ["/Favicon.ico", "page"],
      ["/sign-in/", "page"],
      ["/sign-in/more", "page"],
      ["/Sign-in", "page"],
      ["/sign-in.txt", "page"],
      ["/api/session/", "api"],
      ["/sign-in/link/", "page"],
      ["/sign-in/link/more", "page"],
      ["/api/session/more", "api"],
      ["/api/session/email/", "api"],
      ["/api/session/link/more", "api"],
      ["/api/session/sign-out/more", "api"],
      ["/api/sessions", "api"],
      ["/api/cron", "api"],
      ["/api/cron/", "api"],
      ["/api/cron/minute/", "api"],
      ["/api/cron/minute/more", "api"],
      ["/api/cron/../bot", "api"],
      ["/api/cron/..%2Fbot", "api"],
      ["/api/cron/%2e%2e/bot", "api"],
      ["/api/cron/Minute", "api"],
      ["/api/cron/minute;x", "api"],
      ["/api/cronjob", "api"],
      ["/api/recorder/health/", "api"],
      ["/api/recorder/health/more", "api"],
      ["/api/recorder", "api"],
      ["/API/cron/minute", "page"],
      ["/apix", "page"],
    ]
    for (const [pathname, kind] of lookalikes)
      expect(routeClassOf(pathname), pathname).toBe(kind)
  })
})

describe("decide: no lock, on a developer's machine", () => {
  it("lets every address through, with or without a session", () => {
    for (const kind of KINDS.filter((kind) => kind !== "sign_in"))
      for (const pathname of ADDRESSES[kind])
        for (const hasSession of [false, true])
          for (const method of ["GET", "POST"])
            expect(
              ask(pathname, { lock: "open", hasSession, method }),
              `${method} ${pathname}`
            ).toEqual(PASS)
  })

  it("has nothing to sign in to, so the sign-in page leads on", () => {
    expect(ask(SIGN_IN_PATH, { lock: "open" })).toEqual(toSignIn("/"))
    expect(ask(SIGN_IN_PATH, { lock: "open", search: "?next=%2Fbot" })).toEqual(
      toSignIn("/bot")
    )
    expect(
      ask(SIGN_IN_PATH, {
        lock: "open",
        search: "?next=https%3A%2F%2Felsewhere.example",
      })
    ).toEqual(toSignIn("/"))
  })
})

describe.each<LockState>(["locked", "no_key"])("decide: %s", (lock) => {
  /** A session only counts where there is a key that can have signed it. */
  const sessions = lock === "locked" ? [false] : [false, true]

  it("lets the files, the session addresses and the jobs through without a session", () => {
    for (const kind of ["static", "sign_in_link", "session", "cron"] as const)
      for (const pathname of ADDRESSES[kind])
        for (const hasSession of [false, true])
          for (const method of ["GET", "POST"])
            expect(
              ask(pathname, { lock, hasSession, method }),
              `${method} ${pathname}`
            ).toEqual(PASS)
  })

  it("shows the sign-in page to whoever is not signed in", () => {
    for (const hasSession of sessions)
      for (const method of ["GET", "HEAD", "POST"])
        expect(ask(SIGN_IN_PATH, { lock, hasSession, method })).toEqual(PASS)
  })

  it("sends a page to the sign-in page, which leads back to it", () => {
    for (const hasSession of sessions) {
      expect(ask("/", { lock, hasSession })).toEqual(toSignIn("/sign-in"))
      expect(ask("/bot", { lock, hasSession })).toEqual(
        toSignIn("/sign-in?next=%2Fbot")
      )
      expect(
        ask("/journal", { lock, hasSession, search: "?day=2026-12-28&x=1" })
      ).toEqual(toSignIn("/sign-in?next=%2Fjournal%3Fday%3D2026-12-28%26x%3D1"))
      expect(ask("/bot", { lock, hasSession, method: "HEAD" })).toEqual(
        toSignIn("/sign-in?next=%2Fbot")
      )
      for (const pathname of ADDRESSES.page)
        expect(ask(pathname, { lock, hasSession }), pathname).toMatchObject({
          do: "go",
        })
    }
  })

  it("locks the sample gallery like any other page", () => {
    for (const hasSession of sessions) {
      expect(ask("/kit", { lock, hasSession })).toEqual(
        toSignIn("/sign-in?next=%2Fkit")
      )
      expect(ask("/kit/up-down", { lock, hasSession })).toEqual(
        toSignIn("/sign-in?next=%2Fkit%2Fup-down")
      )
    }
  })

  it("refuses a page that is written to, because a form cannot be sent on", () => {
    for (const hasSession of sessions)
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])
        expect(ask("/bot", { lock, hasSession, method }), method).toEqual(
          refused(lock)
        )
  })

  it("refuses every address under /api with 401 and a reason", () => {
    for (const hasSession of sessions)
      for (const pathname of ADDRESSES.api)
        for (const method of ["GET", "HEAD", "POST", "PUT", "DELETE"])
          expect(
            ask(pathname, { lock, hasSession, method }),
            `${method} ${pathname}`
          ).toEqual(refused(lock))
  })

  it("does not take the jobs' secret for anything but a report on health", () => {
    for (const kind of ["api", "page"] as const)
      for (const pathname of ADDRESSES[kind])
        expect(
          ask(pathname, { lock, hasJobSecret: true }),
          pathname
        ).not.toEqual(PASS)
  })

  it("takes the programs' token for the capabilities, and nowhere else", () => {
    for (const pathname of ADDRESSES.program) {
      expect(ask(pathname, { lock }), pathname).toEqual(refused(lock))
      expect(ask(pathname, { lock, hasAgentToken: true }), pathname).toEqual(
        PASS
      )
    }
    for (const kind of ["api", "page", "health", "cron"] as const)
      for (const pathname of ADDRESSES[kind])
        expect(ask(pathname, { lock, hasAgentToken: true }), pathname).toEqual(
          ask(pathname, { lock })
        )
  })

  it("takes the widgets' token for the summary of the bots, only to read, and nowhere else", () => {
    const hasWidgetToken = true
    expect(ask(WIDGET_PATH, { lock })).toEqual(refused(lock))
    for (const method of ["GET", "HEAD"])
      expect(ask(WIDGET_PATH, { lock, hasWidgetToken, method })).toEqual(PASS)
    for (const method of ["POST", "PUT", "DELETE"])
      expect(ask(WIDGET_PATH, { lock, hasWidgetToken, method })).toEqual(
        refused(lock)
      )
    for (const kind of KINDS.filter((kind) => kind !== "widget"))
      for (const pathname of ADDRESSES[kind])
        expect(ask(pathname, { lock, hasWidgetToken }), pathname).toEqual(
          ask(pathname, { lock })
        )
  })

  it("shows the health of the recorder and of the jobs to the jobs' secret, and to nobody without", () => {
    for (const pathname of ADDRESSES.health)
      for (const hasSession of sessions) {
        expect(ask(pathname, { lock, hasSession }), pathname).toEqual(
          refused(lock)
        )
        expect(
          ask(pathname, { lock, hasSession, hasJobSecret: true }),
          pathname
        ).toEqual(PASS)
      }
  })

  it("lets nothing through that only looks like an address on the list", () => {
    for (const pathname of [
      "/_next/static",
      "/_next/image",
      "/_next/data/build/bot.json",
      "/sign-in/more",
      "/api/session/more",
      "/api/cron",
      "/api/cron/minute/more",
      "/api/cron/%2e%2e/bot",
      "/api/recorder/health/more",
      "/api/jobs/health/more",
      "/api/jobs",
    ])
      expect(ask(pathname, { lock }), pathname).not.toEqual(PASS)
  })
})

describe("decide: locked, with the owner's session", () => {
  it("lets every address through", () => {
    for (const kind of KINDS.filter((kind) => kind !== "sign_in"))
      for (const pathname of ADDRESSES[kind])
        for (const method of ["GET", "POST"])
          expect(
            ask(pathname, { hasSession: true, method }),
            `${method} ${pathname}`
          ).toEqual(PASS)
  })

  it("leads on from the sign-in page to the page that was asked for", () => {
    expect(ask(SIGN_IN_PATH, { hasSession: true })).toEqual(toSignIn("/"))
    expect(
      ask(SIGN_IN_PATH, { hasSession: true, search: "?next=%2Fjournal" })
    ).toEqual(toSignIn("/journal"))
    expect(
      ask(SIGN_IN_PATH, {
        hasSession: true,
        search: "?next=%2F%2Fevil.example",
      })
    ).toEqual(toSignIn("/"))
  })
})

describe("decide: a session that ended although its time was not up", () => {
  const over = (parts: Parameters<typeof ask>[1] = {}): Decision => {
    const { pathname, search } = new URL(SIGN_IN_AGAIN, "https://x.example")
    return ask(pathname, { search, hasSession: true, ...parts })
  }

  it("shows the sign-in page, which a cookie with a good signature would skip", () => {
    expect(over()).toEqual(PASS)
    expect(over({ search: "?ended=1&next=%2Fbot" })).toEqual(PASS)
  })

  it("leads on all the same where there is no lock", () => {
    expect(over({ lock: "open" })).toEqual(toSignIn("/"))
  })
})

describe("decide: locked and nobody can sign in", () => {
  it("is not opened by a session, whoever signed it", () => {
    for (const pathname of [...ADDRESSES.api, ...HEALTH_PATHS])
      expect(ask(pathname, { lock: "no_key", hasSession: true })).toEqual(
        refused("no_key")
      )
    for (const pathname of ADDRESSES.page)
      expect(
        ask(pathname, { lock: "no_key", hasSession: true }),
        pathname
      ).toMatchObject({ do: "go" })
  })

  it("names the setting in what an address under /api answers", () => {
    const decision = ask("/api/bot", { lock: "no_key" })
    expect(decision).toMatchObject({ do: "refuse", status: 401 })
    expect(JSON.stringify(decision)).toContain("OWNER_ACCESS_KEY")
  })

  it("is the same off Vercel, with the words for a server of one's own", () => {
    const elsewhere = (pathname: string, hasSession = false): Decision =>
      decide({
        pathname,
        search: "",
        method: "GET",
        lock: { state: "no_key", onVercel: false },
        hasSession,
        hasJobSecret: false,
        hasAgentToken: false,
        hasWidgetToken: false,
      })
    for (const hasSession of [false, true]) {
      for (const pathname of [...ADDRESSES.api, ...HEALTH_PATHS])
        expect(elsewhere(pathname, hasSession), pathname).toEqual({
          do: "refuse",
          status: 401,
          refusal: noKey(false),
        })
      for (const pathname of ADDRESSES.page)
        expect(elsewhere(pathname, hasSession), pathname).toMatchObject({
          do: "go",
        })
      expect(elsewhere(SIGN_IN_PATH, hasSession)).toEqual(PASS)
    }
    expect(JSON.stringify(elsewhere("/api/bot"))).toContain(
      "restart the server"
    )
    expect(JSON.stringify(elsewhere("/api/bot"))).not.toContain("Vercel")
  })
})

describe("what needs no session", () => {
  /** Every address above that a stranger gets through to when the app is locked. */
  const open = (lock: LockState): string[] =>
    KINDS.flatMap((kind) => ADDRESSES[kind]).filter(
      (pathname) => ask(pathname, { lock }).do === "pass"
    )

  it("is the sign-in page, signing in and out, the jobs, and files that say nothing", () => {
    const expected = [
      ...ADDRESSES.static,
      ...ADDRESSES.sign_in,
      ...ADDRESSES.sign_in_link,
      ...ADDRESSES.session,
      ...ADDRESSES.cron,
    ]
    expect(open("locked")).toEqual(expected)
    expect(open("no_key")).toEqual(expected)
  })

  it("holds no page, no data and no command of the owner's", () => {
    const owners = [...ADDRESSES.page, ...ADDRESSES.api, ...ADDRESSES.health]
    for (const lock of ["locked", "no_key"] as const) {
      const letOff = open(lock)
      for (const pathname of owners)
        expect(letOff, pathname).not.toContain(pathname)
      for (const pathname of letOff)
        expect(
          ["static", "sign_in", "sign_in_link", "session", "cron"],
          pathname
        ).toContain(routeClassOf(pathname))
    }
  })
})

describe("nextPath", () => {
  it("keeps a page of this site, with its query and its fragment", () => {
    for (const path of [
      "/",
      "/bot",
      "/journal?day=2026-12-28",
      "/backtest?rule=a%20b&x=1#result",
      "/kit/up-down",
      "/levels#top",
    ])
      expect(nextPath(path), path).toBe(path)
  })

  it("falls back to the first page for anything that leaves this site", () => {
    for (const elsewhere of [
      "https://elsewhere.example",
      "https://elsewhere.example/bot",
      "http://elsewhere.example",
      "//elsewhere.example",
      "//elsewhere.example/bot",
      "///elsewhere.example",
      "/\\elsewhere.example",
      "\\\\elsewhere.example",
      "/\\/elsewhere.example",
      "/..//elsewhere.example",
      "/./\\elsewhere.example",
      "/bot/..//elsewhere.example",
      "/\t/elsewhere.example",
      "/\n/elsewhere.example",
      "/\r\n/elsewhere.example",
      "\t//elsewhere.example",
      " //elsewhere.example",
      "/%09/../../\\elsewhere.example",
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "data:text/html,hello",
      "mailto:someone@elsewhere.example",
      "elsewhere.example",
      "bot",
      "./bot",
      "../bot",
      "?next=/bot",
      "#bot",
      "@elsewhere.example",
      "/\u0000bot",
      "/bot\u007f",
    ])
      expect(nextPath(elsewhere), JSON.stringify(elsewhere)).toBe("/")
  })

  it("never yields an address that a browser reads as another site", () => {
    for (const asked of [
      "/@elsewhere.example",
      "/bot@elsewhere.example",
      "/:elsewhere.example",
      "/%2F%2Felsewhere.example",
      "/%5Celsewhere.example",
      "/.elsewhere.example",
      "/https://elsewhere.example",
    ]) {
      const next = nextPath(asked)
      expect(next.startsWith("/"), asked).toBe(true)
      expect(next.startsWith("//"), asked).toBe(false)
      expect(new URL(next, "https://ktrader.example").origin, asked).toBe(
        "https://ktrader.example"
      )
    }
  })

  it("falls back for what is not a page: the sign-in page, an address under /api, a file", () => {
    for (const notPage of [
      "/sign-in",
      "/sign-in?next=%2Fbot",
      "/api/bot",
      "/api/session/sign-out",
      "/api/cron/minute",
      "/api/recorder/health",
      "/_next/static/chunks/main.js",
      "/favicon.ico",
      "/bot/../api/bot",
    ])
      expect(nextPath(notPage), notPage).toBe("/")
  })

  it("falls back for nothing at all and for what is far too long", () => {
    expect(nextPath(undefined)).toBe("/")
    expect(nextPath(null)).toBe("/")
    expect(nextPath("")).toBe("/")
    expect(nextPath(`/${"a".repeat(2_000)}`)).toBe("/")
    expect(nextPath(`/${"a".repeat(1_999)}`)).toBe(`/${"a".repeat(1_999)}`)
  })

  it("resolves dots before it decides", () => {
    expect(nextPath("/bot/../journal")).toBe("/journal")
    expect(nextPath("/bot/./history")).toBe("/bot/history")
  })
})

describe("signInPath", () => {
  it("leads back to the page that was asked for", () => {
    expect(signInPath("/bot")).toBe("/sign-in?next=%2Fbot")
    expect(signInPath("/journal?day=1&x=2")).toBe(
      "/sign-in?next=%2Fjournal%3Fday%3D1%26x%3D2"
    )
  })

  it("says nothing about where to go when that is the first page anyway", () => {
    for (const asked of ["/", undefined, null, "https://elsewhere.example"])
      expect(signInPath(asked)).toBe("/sign-in")
  })

  it("survives the trip through the address bar", () => {
    for (const asked of ["/bot", "/journal?day=1&x=2", "/backtest?q=a%20b#r"]) {
      const there = new URL(signInPath(asked), "https://ktrader.example")
      expect(nextPath(there.searchParams.get("next"))).toBe(asked)
    }
  })
})

describe("the proxy's matcher", () => {
  const runsFor = (url: string): boolean => proxyRunsFor({ config, url })

  it("runs the proxy for every address that needs a decision", () => {
    for (const kind of KINDS)
      for (const pathname of ADDRESSES[kind])
        if (!pathname.startsWith("/_next/static/"))
          expect(runsFor(pathname), pathname).toBe(true)
    for (const pathname of [
      "/_next/image",
      "/_next/data/build/bot.json",
      "/_next/static",
      "/_next/staticx/main.js",
      "/bot/_next/static/main.js",
    ])
      expect(runsFor(pathname), pathname).toBe(true)
  })

  it("leaves out only Next's own built files, which the decision lets through anyway", () => {
    for (const pathname of [
      "/_next/static/chunks/main.js",
      "/_next/static/css/app.css",
    ]) {
      expect(runsFor(pathname), pathname).toBe(false)
      expect(ask(pathname)).toEqual(PASS)
    }
  })
})
