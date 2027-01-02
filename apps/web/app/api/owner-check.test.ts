/**
 * No address under /api serves anybody without asking who is there and what
 * their account includes. This reads every `route.ts` and fails when a handler
 * is not made with `route` from `server/http.ts`, which checks the person, the
 * feature, the sender, the size and the shape. A new route cannot be forgotten:
 * it uses the helper, or somebody has to add it to the list below and say why.
 */
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

import { describe, expect, it } from "vitest"

import type { RouteClass } from "../../lib/owner/gate"
import { decide, routeClassOf } from "../../lib/owner/gate"

const API = import.meta.dirname
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]

/**
 * The handlers that anybody may ask. They are made with `openRoute`, which
 * checks the sender and the size. Adding a line here opens an address to
 * strangers: say why.
 */
const OPEN: Record<string, string> = {
  "session/route.ts POST":
    "Signing in. This is where a stranger shows the key.",
  "session/sign-out/route.ts POST":
    "Signing out. It reads nothing and only ends two cookies.",
  "session/email/route.ts POST":
    "Signing in by mail. It answers the same for every address.",
  "session/link/route.ts POST":
    "Signing in by mail. Whoever sends it shows the secret of a link.",
  "session/code/route.ts POST":
    "Signing in by mail. Whoever sends it shows the code of a link.",
}

/** Made with the helper, with the feature written out where this test can read it. */
const WITH_HELPER =
  /^export const \w+(?:: \w+)? = route\(\s*\{\s*feature: "(?:live|journal|backtest|practice_bot|real_money|shared_strategies|signed_in|system)",?\s/
const WITH_OPEN_HELPER = /^export const \w+(?:: \w+)? = openRoute\(/
/** A handler that changes something says so. Otherwise the helper would not look at its sender. */
const SAYS_CHANGES = /^[^]*?feature: "\w+",\s*changes: true[\s,]/

/** A scheduled job: Vercel calls it without a cookie, and `cronJob` refuses whoever lacks `CRON_SECRET`. */
const JOB = /^export const GET = cronJob\(/

async function routeFiles(folder: string): Promise<string[]> {
  const found: string[] = []
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const full = path.join(folder, entry.name)
    if (entry.isDirectory()) found.push(...(await routeFiles(full)))
    else if (/^route\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) found.push(full)
  }
  return found.sort()
}

interface Handler {
  /** "bot/commands/route.ts POST" */
  name: string
  file: string
  method: string
  /** From its `export` to just before the next one. */
  source: string
}

/** The handlers a route file exports, however they are written. */
function handlersOf(file: string, source: string): Handler[] {
  const starts = [...source.matchAll(/^export\b.*$/gm)]
  return starts.flatMap((match, index) => {
    const from = match.index
    const to = starts[index + 1]?.index ?? source.length
    const line = match[0]
    const method = METHODS.find((name) =>
      new RegExp(
        `^export\\s+(?:async\\s+)?function\\s+${name}\\b|^export\\s+(?:const|let|var)\\s+${name}\\b|^export\\s*\\{[^}]*\\b${name}\\b|^export\\s*\\*`
      ).test(line)
    )
    return method === undefined
      ? []
      : [
          {
            name: `${file} ${method}`,
            file,
            method,
            source: source.slice(from, to).trim(),
          },
        ]
  })
}

/** The addresses that the proxy lets through without a session. */
const IN_AND_OUT = [
  "session/route.ts",
  "session/sign-out/route.ts",
  "session/email/route.ts",
  "session/link/route.ts",
  "session/code/route.ts",
]

/** An import of `name` from a file whose path ends in `from`, relative or with "@/". */
const importOf = (name: string, from: string): RegExp =>
  new RegExp(
    `import \\{[^}]*\\b${name}\\b[^}]*\\} from "(?:(?:\\.\\./)+|@/(?:app/)?)${from}"`
  )

/** The address a route file answers at, with a made-up word for each part in brackets. */
const addressOf = (file: string): string =>
  `/api/${path.dirname(file).replace(/\[\.{0,3}(\w+)\]/g, "$1")}`

const files = (await routeFiles(API)).map((full) =>
  path.relative(API, full).split(path.sep).join("/")
)
const sources = new Map(
  await Promise.all(
    files.map(
      async (file) =>
        [file, await readFile(path.join(API, file), "utf8")] as const
    )
  )
)
const handlers = files.flatMap((file) =>
  handlersOf(file, sources.get(file) ?? "")
)

describe("every route under /api", () => {
  it("is found, so that this test does not pass on an empty list", () => {
    expect(files.length).toBeGreaterThanOrEqual(20)
    expect(handlers.length).toBeGreaterThanOrEqual(21)
    expect(files).toContain("bot/commands/route.ts")
    expect(files).toContain("stream/route.ts")
    expect(files).toContain("backtest/runs/[run]/result/route.ts")
  })

  it("exports its handlers in a way this test can read", () => {
    for (const file of files) {
      const source = sources.get(file) ?? ""
      // Re-exports and defaults would hide a handler from the checks below.
      expect(source, file).not.toMatch(/^export\s*(\*|\{|default\b)/m)
      expect(
        handlers.filter((handler) => handler.file === file).length,
        file
      ).toBeGreaterThanOrEqual(1)
    }
  })

  it.each(handlers)(
    "$name is made with the helper, or is on the list",
    ({ name, file, method, source }) => {
      const whole = sources.get(file) ?? ""
      if (file.startsWith("cron/")) {
        expect(source).toMatch(JOB)
        expect(whole).toContain('from "../cron"')
        return
      }
      if (OPEN[name] !== undefined) {
        expect(OPEN[name]).not.toBe("")
        expect(source).toMatch(WITH_OPEN_HELPER)
        expect(whole).toMatch(importOf("openRoute", "server/http"))
        return
      }
      expect(source).toMatch(WITH_HELPER)
      expect(whole).toMatch(importOf("route", "server/http"))
      if (method !== "GET" && method !== "HEAD")
        expect(source).toMatch(SAYS_CHANGES)
    }
  )

  it("lists no open address that is not there any more", () => {
    const names = new Set(handlers.map((handler) => handler.name))
    for (const name of Object.keys(OPEN)) expect(names, name).toContain(name)
  })

  it("is treated by the proxy as what it is", () => {
    const expected = (file: string): RouteClass[] => {
      if (file.startsWith("cron/")) return ["cron"]
      if (IN_AND_OUT.includes(file)) return ["session"]
      // Shut as every other address is, but a monitor gets through with the jobs' secret.
      if (file === "recorder/health/route.ts") return ["health"]
      if (file === "jobs/health/route.ts") return ["health"]
      // The owner's own programs get through with their token, and only here.
      if (file.startsWith("capabilities/") || file === "mcp/route.ts")
        return ["program"]
      // The widgets get through with a token that opens this and nothing else.
      if (file === "bots/summary/route.ts") return ["widget"]
      return ["api"]
    }
    for (const file of files)
      expect(expected(file), file).toContain(routeClassOf(addressOf(file)))
  })

  it("takes a secret in place of a session only where the proxy does", () => {
    const TAKES: readonly (readonly [RouteClass, RegExp])[] = [
      ["health", /\bmonitors: true\b/],
      ["program", /\bprograms: "/],
      ["widget", /\bwidgets: true\b/],
    ]
    for (const file of files)
      for (const [kind, option] of TAKES)
        expect(option.test(sources.get(file) ?? ""), `${file}: ${kind}`).toBe(
          routeClassOf(addressOf(file)) === kind
        )
  })

  it("is shut by the proxy too, unless it is a job or signs in or out", () => {
    for (const { name, file, method } of handlers) {
      const decision = decide({
        pathname: addressOf(file),
        search: "",
        method,
        lock: { state: "locked" },
        hasSession: false,
        hasJobSecret: false,
        hasAgentToken: false,
        hasWidgetToken: false,
      })
      const isOpen = file.startsWith("cron/") || IN_AND_OUT.includes(file)
      expect(decision.do, name).toBe(isOpen ? "pass" : "refuse")
    }
  })
})

describe("the check itself", () => {
  it("accepts a route made with the helper, and only with a feature written out", () => {
    const made = (source: string): boolean => WITH_HELPER.test(source)
    expect(
      made('export const GET = route({ feature: "live" }, () => answer())')
    ).toBe(true)
    expect(
      made(
        'export const POST = route(\n  {\n    feature: "backtest",\n    changes: true,\n  },\n  save\n)'
      )
    ).toBe(true)
    for (const source of [
      "export async function GET() { return answer() }",
      "export async function GET() { return (await requireOwner()) ?? answer() }",
      "export async function GET() { const viewer = await requireUser()\n  if (viewer instanceof Response) return viewer\n  return answer() }",
      "export const GET = route({}, () => answer())",
      "export const GET = route({ feature }, () => answer())",
      'export const GET = route({ feature: "everything" }, () => answer())',
      'export const GET = answer(route({ feature: "live" }, read))',
      "export const GET = openRoute(() => answer())",
    ])
      expect(made(source), source).toBe(false)
  })

  it("wants a route that changes something to say so", () => {
    expect(
      SAYS_CHANGES.test(
        'export const POST = route({ feature: "live", changes: true }, save)'
      )
    ).toBe(true)
    expect(
      SAYS_CHANGES.test(
        'export const POST = route({ feature: "live", changes: true, body }, save)'
      )
    ).toBe(true)
    expect(
      SAYS_CHANGES.test('export const POST = route({ feature: "live" }, save)')
    ).toBe(false)
  })

  it("finds handlers however they are exported", () => {
    const found = handlersOf(
      "x/route.ts",
      [
        "export const maxDuration = 30",
        "export async function GET() {}",
        "export function POST() {}",
        "export const PUT = make()",
        "export { DELETE } from './other'",
      ].join("\n")
    ).map((handler) => handler.method)
    expect(found).toEqual(["GET", "POST", "PUT", "DELETE"])
  })
})

describe("every file that reads the owner's data on the server", () => {
  const WEB = path.resolve(API, "..", "..")
  /** What reaches the database, the file storage or the viewer. */
  const READS =
    /\b(getDocuments|getDb|getViewer|storageOf|systemDocuments|systemStorage)\(/
  /** Asks for the person and names a feature. */
  const ASKS_FEATURE =
    /\bawait requireViewerPage\("\w+"\)|= route\(\s*\{\s*feature: "\w+"/
  /** Asks only for the person. */
  const ASKS = /\bawait requireUserPage\(\)/

  /** The files that ask only for the person, and where the feature is asked for instead. */
  const NO_FEATURE: Record<string, string> = {
    "app/api/backtest/tools.ts":
      "Its routes name the feature, and the page's reading asks can().",
    "app/api/bot/tools.ts": "app/api/bot/service.ts asks can().",
    "server/capabilities/tools.ts":
      "server/capabilities/invoke.ts asks for the feature of each capability.",
    "server/users/service.ts":
      "Its routes and capabilities ask for `system`, and it refuses whoever is not the super user.",
    "app/flow/kept.ts":
      "The reading `flow` of server/pages/readings.ts names the feature first.",
    "app/journal/sources.ts":
      "The readings `journal` and `lab` of server/pages/readings.ts ask can().",
  }

  const TAKES_A_VIEWER: Record<string, RegExp> = {
    "server/capabilities/tools.ts": /openTools\(viewer: Viewer\)/,
    "server/users/service.ts":
      /userTools\(viewer: Viewer\): UserTools \{\s*if \(!isSuperUser\(viewer\)\)\s*throw/,
  }

  async function sourcesIn(folder: string): Promise<string[]> {
    const found: string[] = []
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name)
      if (entry.isDirectory()) found.push(...(await sourcesIn(full)))
      else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name))
        found.push(full)
    }
    return found
  }

  it("lets nobody but the sign-in and the super user's service see who belongs to an address", async () => {
    const openers: string[] = []
    for (const folder of ["app", "components", "lib", "server", "worker"])
      for (const full of await sourcesIn(path.join(WEB, folder)))
        for (const [, names = "", from = ""] of (
          await readFile(full, "utf8")
        ).matchAll(/import \{([^}]*)\} from "(\.[^"]*)"/g))
          if (
            path.join(path.dirname(full), from) ===
              path.join(WEB, "server/users/store") &&
            /(?<!type )\basOperator\b/.test(names)
          )
            openers.push(path.relative(WEB, full))
    expect(openers.sort()).toEqual([
      "server/users/mail-sign-in.ts",
      "server/users/service.ts",
    ])
  })

  it("names a reason for every file on the list", () => {
    for (const [file, why] of Object.entries(NO_FEATURE))
      expect(why, file).toMatch(/\.$/)
  })

  /** The source of each reading in `server/pages/readings.ts`, by its name. */
  const readingsOf = (source: string): Map<string, string> => {
    const starts = [...source.matchAll(/^ {2}(\w+): reading\b/gm)]
    return new Map(
      starts.map((match, index) => [
        match[1] ?? "",
        source.slice(match.index, starts[index + 1]?.index),
      ])
    )
  }

  it("shows News and the kept Flow history only with a feature", async () => {
    const readings = readingsOf(
      await readFile(path.join(WEB, "server/pages/readings.ts"), "utf8")
    )
    expect(readings.get("news")).toMatch(ASKS_FEATURE)
    expect(readings.get("flow")).toMatch(ASKS_FEATURE)
  })

  it("shows the Journal, the Lab and the backtests only with a feature too", async () => {
    const readings = readingsOf(
      await readFile(path.join(WEB, "server/pages/readings.ts"), "utf8")
    )
    for (const name of ["journal", "lab"])
      expect(readings.get(name), name).toMatch(
        /const sources = await requestSources\(\)\s*if \(!can\(sources\.viewer, "journal"\)\) return null\s/
      )
    expect(readings.get("backtest")).toContain(
      'return can(tools.viewer, "backtest") ? readSetup(tools) : null'
    )
  })

  it("asks in every reading of a page before it reads, or with what it reads through", async () => {
    const source = await readFile(
      path.join(WEB, "server/pages/readings.ts"),
      "utf8"
    )
    const readings = readingsOf(source)
    expect(readings.size).toBeGreaterThanOrEqual(19)
    // These open the tools, which ask for the owner: see the list above.
    const FIRST =
      /async \([^)]*\) => \{\s*(?:const viewer = await requireUserPage\(\)|const viewer = await requireViewerPage\("\w+"\)|const bots = await bothBots\(\)|const tools = await botTools\("paper"\)|const found = await onList\(id, botTools\)|const context = await request(?:Wakes|Candidates|Lab)\(\)|const tools = await backtestTools\(\)|const sources = await requestSources\(\))/
    for (const [name, reading] of readings) expect(reading, name).toMatch(FIRST)
  })

  it("is not a page or a component: those ask `pageReading`, which a frontend needs", async () => {
    const REACHES =
      /\b(getDocuments|getDb|getViewer|getProfile|storageOf|systemStorage|botTools|backtestTools|requestSources|requestWakes|requestCandidates|requestLab|currentFlowHistory|missingSettings)\(/
    const shown = (
      await Promise.all(
        ["app", "components"].map((folder) => sourcesIn(path.join(WEB, folder)))
      )
    )
      .flat()
      .filter((full) => full.endsWith(".tsx"))
    expect(shown.length).toBeGreaterThan(50)
    for (const full of shown) {
      const source = await readFile(full, "utf8")
      // The browser has no storage to read.
      if (source.startsWith('"use client"')) continue
      expect(source, full).not.toMatch(REACHES)
    }
  })

  it("asks who is there in the same file, and names a feature or is on the list", async () => {
    const all = (
      await Promise.all(
        ["app", "components", "lib", "server", "worker"].map((folder) =>
          sourcesIn(path.join(WEB, folder))
        )
      )
    ).flat()
    const readers: string[] = []
    for (const full of all) {
      const source = await readFile(full, "utf8")
      if (!READS.test(source)) continue
      const file = path.relative(WEB, full).split(path.sep).join("/")
      readers.push(file)
      // The jobs run without anybody at a browser, behind `CRON_SECRET`.
      if (file.startsWith("app/api/cron/")) continue
      // The one place that looks the person up, for all who ask here, and the one that opens the
      // stores of their tenant. `tenants.test.ts` beside this holds both.
      if (file === "app/owner.ts" || file === "server/storage.ts") continue
      // What it keeps is the same for everybody, and `requestSources` asks before it is shown.
      if (file === "app/journal/cached.ts") continue
      // Nobody is signed in yet when the sign-in looks for an address. The test below holds who opens it.
      if (file === "server/users/store.ts") continue
      if (ASKS_FEATURE.test(source)) continue
      expect(NO_FEATURE[file], `${file} names no feature`).toBeDefined()
      // Takes the viewer from a route, and says so in its type.
      const takes = TAKES_A_VIEWER[file]
      if (takes) {
        expect(source).toMatch(takes)
        expect(source).not.toMatch(/getViewer/)
        continue
      }
      expect(source, file).toMatch(ASKS)
    }
    // The pages' readers that were there when the lock was built are all found.
    expect(readers).toEqual(
      expect.arrayContaining([
        "app/api/backtest/tools.ts",
        "app/api/bot/tools.ts",
        "app/api/start/route.ts",
        "app/api/stream/route.ts",
        "app/flow/kept.ts",
        "app/journal/sources.ts",
        "server/pages/readings.ts",
      ])
    )
  })
})
