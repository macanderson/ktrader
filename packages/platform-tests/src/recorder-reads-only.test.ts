/**
 * What runs on Vercel for the recorder only reads. The imports are followed through
 * `apps/recorder`, `packages/live` and the routes of `apps/web`. It is here and not in the
 * recorder because turbo keeps no result of this package: in the recorder, every change to the
 * web app would have to run all of the recorder's tests again.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

/** The repository. */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const inRoot = (path: string): string => join(ROOT, path)

const isCode = (name: string): boolean =>
  /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)

/** Every source file under a folder that runs in production. */
function filesIn(folder: string): string[] {
  return readdirSync(inRoot(folder)).flatMap((name) => {
    const path = join(folder, name)
    if (statSync(inRoot(path)).isDirectory())
      return name === "testing" ? [] : filesIn(path)
    return isCode(name) ? [path] : []
  })
}

/** Everything lane L added that runs on Vercel. */
const OURS = [
  ...filesIn("apps/recorder/src/shift"),
  ...filesIn("packages/live/src/jobs/record"),
  ...filesIn("apps/web/app/api/cron/record"),
  ...filesIn("apps/web/app/api/cron/pack"),
  ...filesIn("apps/web/app/api/recorder/health"),
]

const importsOf = (path: string): string[] =>
  [
    ...readFileSync(inRoot(path), "utf8").matchAll(
      /(?:from|import)\s+"([^"]+)"|import\("([^"]+)"\)/g
    ),
  ].map((match) => match[1] ?? match[2] ?? "")

/** A relative import, as the file it names. Null when it is a package. */
function fileOf(from: string, name: string): string | null {
  if (!name.startsWith(".")) return null
  const base = join(dirname(from), name)
  for (const end of [".ts", ".tsx", "/index.ts"])
    if (existsSync(inRoot(base + end))) return base + end
  throw new Error(`${from} imports ${name}, which is not a file.`)
}

/** The recorder's own files that a shift runs, followed from import to import, and the packages they ask for. */
function closure(start: string[]): { files: string[]; packages: Set<string> } {
  const files = new Set(start)
  const packages = new Set<string>()
  const waiting = [...start]
  for (let path = waiting.pop(); path !== undefined; path = waiting.pop())
    for (const name of importsOf(path)) {
      const file = fileOf(path, name)
      if (file === null) packages.add(name)
      else if (!files.has(file)) {
        files.add(file)
        waiting.push(file)
      }
    }
  return { files: [...files].sort(), packages }
}

/**
 * `FORBIDDEN_SOURCES` of the recorder, read from its text: nobody may import an app. Throws
 * when the list is written in another way, so that it never counts as empty.
 */
function forbiddenSources(): string[] {
  const file = "apps/recorder/src/sources.ts"
  const [, list] =
    /export const FORBIDDEN_SOURCES = \[([^\]]*)\] as const/.exec(
      readFileSync(inRoot(file), "utf8")
    ) ?? []
  const sources = list?.split(",").map((one) => one.trim())
  if (sources?.at(-1) === "") sources.pop()
  if (!sources?.length || !sources.every((one) => /^"[^"]+"$/.test(one)))
    throw new Error(
      `${file} has to hold FORBIDDEN_SOURCES as a plain list of strings, or ${import.meta.filename} has to read it in another way.`
    )
  return sources.map((one) => one.slice(1, -1))
}

describe("what runs on Vercel for the recorder", () => {
  it("is found", () => {
    expect(OURS.length).toBeGreaterThan(15)
    for (const file of [
      "apps/recorder/src/shift/shift.ts",
      "apps/recorder/src/shift/packer.ts",
      "packages/live/src/jobs/record/record.ts",
      "apps/web/app/api/cron/record/route.ts",
      "apps/web/app/api/cron/pack/route.ts",
      "apps/web/app/api/recorder/health/route.ts",
    ])
      expect(OURS).toContain(file)
  })

  it("has no way to place, change or cancel an order", () => {
    const { files, packages } = closure(OURS)
    // The recorder's feeds and files are part of it.
    expect(files).toContain("apps/recorder/src/kalshi-feed.ts")
    expect(files.length).toBeGreaterThan(OURS.length)
    for (const name of packages)
      expect(name, "an imported package").not.toMatch(
        /gateway|portfolio|(^|[/-])orders?($|[/-])|\/risk|(^|\/)bot($|\/)/i
      )
    const changing: string[] = []
    for (const file of files) {
      const text = readFileSync(inRoot(file), "utf8")
      const where = relative(ROOT, inRoot(file))
      // No request that changes anything at Kalshi, and no address to send one to.
      if (/["'`](POST|PUT|PATCH|DELETE)["'`]/.test(text)) changing.push(where)
      expect(text, where).not.toMatch(/hosts\.write\b/i)
      expect(text, where).not.toMatch(/\/portfolio\//)
      expect(text, where).not.toMatch(/\.send\(/)
      // Only the key that may read is ever named.
      expect(text, where).not.toMatch(/KALSHI_(TRADE|DEMO)_/)
      expect(text, where).not.toMatch(/\.find\([^)]*["'`](trade|demo)["'`]/)
      expect(text, where).not.toMatch(/BOT_ALLOW_LIVE/)
    }
    // The one request that is not a GET is the nightly line, sent to the owner's own webhook.
    expect(changing).toEqual(["apps/recorder/src/notify.ts"])
    expect(
      readFileSync(inRoot("apps/recorder/src/notify.ts"), "utf8")
    ).not.toMatch(/kalshi\.com|@ktrader\/kalshi/)
  })

  it("asks Kalshi's REST API for lists, minute prices and trades only", () => {
    const shift = readFileSync(
      inRoot("apps/recorder/src/shift/shift.ts"),
      "utf8"
    )
    const nightly = readFileSync(
      inRoot("apps/recorder/src/shift/nightly.ts"),
      "utf8"
    )
    expect(shift).toContain('rest: Pick<KalshiRest, "list">')
    expect(nightly).toContain(
      'rest: Pick<KalshiRest, "list" | "candles" | "trades">'
    )
    // The record route builds its client without a key.
    const route = readFileSync(
      inRoot("apps/web/app/api/cron/record/route.ts"),
      "utf8"
    )
    expect(route).toContain(
      `new KalshiRest({
  budget: createBudget(SHIFT_PACE),
  fetch: countedFetch("shift"),
})`
    )
    expect(route).not.toMatch(/sign\s*:/)
  })

  it("takes prices from Kraken and Bitstamp only", () => {
    const { files, packages } = closure(OURS)
    const exchanges = [...packages]
      .filter((name) => name.startsWith("@ktrader/feeds/exchanges/"))
      .map((name) => name.split("/").at(-1))
      .sort()
    // `watch` is the two of them together, for the jobs' own clients.
    expect(exchanges).toEqual([
      "bitstamp",
      "exchange",
      "kraken",
      "socket",
      "watch",
    ])
    expect(
      importsOf("packages/feeds/src/exchanges/watch.ts").filter(
        (name) => name.startsWith("./") && !/exchange|socket/.test(name)
      )
    ).toEqual(["./bitstamp", "./kraken"])
    // Outside comments, the exchanges that are ruled out are named in one place: the list that refuses them.
    const forbidden = [...forbiddenSources(), "cryptocom"]
    expect(forbidden).toEqual(
      expect.arrayContaining(["coinbase", "gemini", "crypto.com", "bullish"])
    )
    const named = files.filter((file) => {
      const code = readFileSync(inRoot(file), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "")
        .toLowerCase()
      return forbidden.some((source) => code.includes(source))
    })
    expect(named).toEqual(["apps/recorder/src/sources.ts"])
  })
})
