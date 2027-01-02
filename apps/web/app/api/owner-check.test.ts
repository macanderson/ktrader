/**
 * No address under /api serves anybody without asking who is there and what
 * their account includes. This reads every `route.ts` and fails when a handler
 * is not made with `route` from `server/http.ts`, which checks the person, the
 * feature, the sender, the size and the shape. A new route cannot be forgotten:
 * it uses the helper, or somebody has to add it to a list below and say why.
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
}

/**
 * Routes that still ask for the owner themselves and name no feature here, and
 * who moves them to the helper. A route may move at any time: it then passes as
 * every other does, and its line can go.
 */
const NOT_MOVED: Record<string, string> = {
  "backtest/route.ts": "Lane 1B.",
  "backtest/rules/route.ts": "Lane 1B.",
  "backtest/runs/route.ts": "Lane 1B.",
  "backtest/runs/[run]/result/route.ts": "Lane 1B.",
  "backtest/shards/[dataset]/[shard]/route.ts": "Lane 1B.",
  "jobs/health/route.ts": "A monitor asks it with the jobs' secret.",
  "recorder/health/route.ts":
    "A monitor asks it with the jobs' secret. It moves with jobs/health.",
  "kalshi/check/route.ts": "In no lane yet. It asks can() itself.",
  "start/route.ts": "In no lane yet. It asks can() itself.",
  "stream/route.ts": "In no lane yet. It asks can() itself.",
}

/** Made with the helper, with the feature written out where this test can read it. */
const WITH_HELPER =
  /^export const \w+(?:: \w+)? = route\(\s*\{\s*feature: "(?:live|journal|backtest|practice_bot|real_money|signed_in|system)",?\s/
const WITH_OPEN_HELPER = /^export const \w+(?:: \w+)? = openRoute\(/
/** A handler that changes something says so. Otherwise the helper would not look at its sender. */
const SAYS_CHANGES = /^[^]*?feature: "\w+",\s*changes: true,/

/** A scheduled job: Vercel calls it without a cookie, and `cronJob` refuses whoever lacks `CRON_SECRET`. */
const JOB = /^export const GET = cronJob\(/

/**
 * The check as the first thing a handler does: of the owner alone, or of whoever is signed in
 * with their viewer. Only `connection()` may come before it.
 */
const OWNER_FIRST =
  /^export async function \w+\([^)]*\): Promise<Response> \{\s*(?:await connection\(\)\s*)?(?:const stranger = await (?:requireOwner|requireOwnerOrJob)\(\)\s*if \(stranger\) return stranger\b|const viewer = await requireUser\(\)\s*if \(viewer instanceof Response\) return viewer\b|return \(?\s*\(await (?:requireOwner|requireOwnerOrJob)\(\)\) \?\?)/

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

/** The two addresses that the proxy lets through without a session. */
const IN_AND_OUT = ["session/route.ts", "session/sign-out/route.ts"]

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
    "$name is made with the helper, or is on a list",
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
      if (NOT_MOVED[file] !== undefined && !WITH_HELPER.test(source)) {
        expect(source).toMatch(OWNER_FIRST)
        expect(whole).toMatch(
          importOf("require(?:Owner|OwnerOrJob|User)", "owner")
        )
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
  const first = (body: string): boolean =>
    OWNER_FIRST.test(
      `export async function GET(request: Request): Promise<Response> {\n${body}\n}`
    )

  it("accepts the two ways the owner check is written", () => {
    expect(
      first(
        "  const stranger = await requireOwner()\n  if (stranger) return stranger\n  return answer()"
      )
    ).toBe(true)
    expect(
      first(
        "  await connection()\n  const stranger = await requireOwner()\n  if (stranger) return stranger"
      )
    ).toBe(true)
    expect(first("  return (await requireOwner()) ?? answer()")).toBe(true)
    expect(
      first(
        "  await connection()\n  return (\n    (await requireOwnerOrJob()) ??\n    health()\n  )"
      )
    ).toBe(true)
  })

  it("accepts a handler that asks who is signed in and keeps the viewer", () => {
    expect(
      first(
        "  await connection()\n  const viewer = await requireUser()\n  if (viewer instanceof Response) return viewer\n  return answer()"
      )
    ).toBe(true)
  })

  it("fails a handler that reads first, forgets the check or throws its answer away", () => {
    for (const body of [
      "  return answer()",
      "  const data = await read()\n  const stranger = await requireOwner()\n  if (stranger) return stranger",
      "  await requireOwner()\n  return answer()",
      "  await requireUser()\n  return answer()",
      "  const viewer = await requireUser()\n  return answer()",
      "  const stranger = await requireOwner()\n  return answer()",
      "  const stranger = requireOwner()\n  if (stranger) return stranger",
      "  // const stranger = await requireOwner()\n  return answer()",
      "  if (false) { const stranger = await requireOwner()\n  if (stranger) return stranger }",
    ])
      expect(first(body), body).toBe(false)
  })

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
  const ASKS =
    /\bawait (requireOwner|requireOwnerOrJob|requireUser|requireUserPage)\(\)/

  /** The files that ask only for the person, and where the feature is asked for instead. */
  const NO_FEATURE: Record<string, string> = {
    "app/api/backtest/tools.ts":
      "lib/backtest/server/service.ts asks can(). Lane 1B moves it.",
    "app/api/bot/tools.ts": "app/api/bot/service.ts asks can().",
    "app/api/start/route.ts": "It asks can() itself.",
    "app/api/stream/route.ts": "It asks can() itself.",
    "app/api/jobs/health/route.ts": "A monitor asks it with the jobs' secret.",
    "server/capabilities/tools.ts":
      "server/capabilities/invoke.ts asks for the feature of each capability.",
    "app/flow/kept.ts": "app/(app)/flow/page.tsx names the feature first.",
    "app/journal/sources.ts": "The Journal and the Lab ask can().",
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

  it("names a reason for every file on the list", () => {
    for (const [file, why] of Object.entries({ ...NO_FEATURE, ...NOT_MOVED }))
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
      if (ASKS_FEATURE.test(source)) continue
      expect(NO_FEATURE[file], `${file} names no feature`).toBeDefined()
      // Takes the viewer from a route, and says so in its type.
      if (file === "server/capabilities/tools.ts") {
        expect(source).toMatch(/openTools\(viewer: Viewer\)/)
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
