/**
 * No address under /api serves the owner without asking who is there. This
 * reads every `route.ts` and fails when a handler neither starts with the
 * owner check nor is on the short list below, so a new route cannot be
 * forgotten: it has to take a side here.
 */
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

import { describe, expect, it } from "vitest"

import type { RouteClass } from "../../lib/owner/gate"
import { decide, routeClassOf } from "../../lib/owner/gate"

const API = import.meta.dirname
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]

/**
 * The handlers that answer without the owner's session, and what each has to
 * do in its place. Adding a line here opens an address to strangers: say why.
 */
const NO_SESSION: Record<string, { why: string; must: RegExp }> = {
  "session/route.ts POST": {
    why: "Signing in. This is where a stranger shows the key.",
    must: /^export async function POST\(request: Request\): Promise<Response> \{\s*return signIn\(request\)\s*\}$/,
  },
  "session/sign-out/route.ts POST": {
    why: "Signing out. It reads nothing and only ends a cookie.",
    must: /^export function POST\(request: Request\): Response \{\s*return signOut\(request\)\s*\}$/,
  },
}

/** A scheduled job: Vercel calls it without a cookie, and `cronJob` refuses whoever lacks `CRON_SECRET`. */
const JOB = /^export const GET = cronJob\(/

/** The owner check as the first thing a handler does. Only `connection()` may come before it. */
const OWNER_FIRST =
  /^export async function \w+\([^)]*\): Promise<Response> \{\s*(?:await connection\(\)\s*)?(?:const stranger = await (?:requireOwner|requireOwnerOrJob)\(\)\s*if \(stranger\) return stranger\b|return \(?\s*\(await (?:requireOwner|requireOwnerOrJob)\(\)\) \?\?)/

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
    expect(files.length).toBeGreaterThanOrEqual(21)
    expect(handlers.length).toBeGreaterThanOrEqual(22)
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
    "$name asks for the owner first, or is on the list",
    ({ name, file, source }) => {
      const listed = NO_SESSION[name]
      if (listed !== undefined) {
        expect(listed.why).not.toBe("")
        expect(source).toMatch(listed.must)
        return
      }
      if (file.startsWith("cron/")) {
        expect(source).toMatch(JOB)
        expect(sources.get(file)).toContain('from "../cron"')
        return
      }
      expect(source).toMatch(OWNER_FIRST)
      expect(sources.get(file)).toMatch(
        /import \{[^}]*\brequireOwner(OrJob)?\b[^}]*\} from "(\.\.\/)+owner"/
      )
    }
  )

  it("lists nothing that is not there any more", () => {
    const names = new Set(handlers.map((handler) => handler.name))
    for (const name of Object.keys(NO_SESSION))
      expect(names, name).toContain(name)
  })

  it("is treated by the proxy as what it is", () => {
    const expected = (file: string): RouteClass => {
      if (file.startsWith("cron/")) return "cron"
      if (file.startsWith("session/")) return "session"
      if (file === "recorder/health/route.ts") return "health"
      return "api"
    }
    for (const file of files)
      expect(routeClassOf(addressOf(file)), file).toBe(expected(file))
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
      })
      const isOpen = file.startsWith("cron/") || file.startsWith("session/")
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

  it("fails a handler that reads first, forgets the check or throws its answer away", () => {
    for (const body of [
      "  return answer()",
      "  const data = await read()\n  const stranger = await requireOwner()\n  if (stranger) return stranger",
      "  await requireOwner()\n  return answer()",
      "  const stranger = await requireOwner()\n  return answer()",
      "  const stranger = requireOwner()\n  if (stranger) return stranger",
      "  // const stranger = await requireOwner()\n  return answer()",
      "  if (false) { const stranger = await requireOwner()\n  if (stranger) return stranger }",
    ])
      expect(first(body), body).toBe(false)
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
  const READS = /\b(getDocuments|getDb|getViewer)\(/
  const ASKS = /\bawait (requireOwner|requireOwnerOrJob|requireOwnerPage)\(\)/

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

  it("asks for the owner in the same file, unless it belongs to a scheduled job", async () => {
    const all = (
      await Promise.all(
        ["app", "components", "lib", "worker"].map((folder) =>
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
      expect(source, file).toMatch(ASKS)
    }
    // The pages' readers that were there when the lock was built are all found.
    expect(readers).toEqual(
      expect.arrayContaining([
        "app/api/backtest/tools.ts",
        "app/api/bot/tools.ts",
        "app/api/settings/tools.ts",
        "app/api/start/route.ts",
        "app/api/stream/route.ts",
        "app/flow/kept.ts",
        "app/journal/sources.ts",
        "app/(app)/news/page.tsx",
        "app/settings/[page]/page.tsx",
        "components/shell/account.tsx",
      ])
    )
  })
})
