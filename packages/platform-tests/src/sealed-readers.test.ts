/**
 * No capability reads market history past the seal of `packages/live/src/jobs/seal.ts`. The
 * imports are followed from `apps/web/server/capabilities`, and every file there that uses a
 * raw reader of history, one that does not ask who reads, has to be in `READERS` with what
 * keeps the sealed weeks shut. A new one fails here.
 *
 * To fix a failure: read through a reader that takes a `Caller` (`jobs/readers.ts`,
 * `jobs/backtest-history.ts`, `strategies.ts`, `scores.ts`, `track.ts`, `candidate-standing.ts`), or ask the seal in the
 * file itself, and add the line to `READERS`. Write "open" only with the reason why an agent
 * may have it.
 *
 * It also holds what a bot runs away from the seal: a merge never changes what a running bot does.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..")
const SEAL = "packages/live/src/jobs/seal.ts"
const CAPABILITIES = "apps/web/server/capabilities"

/** The code of a file without its comments, which name readers too. */
const codeOf = (path: string): string =>
  readFileSync(join(ROOT, path), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")

/** Every source file under a folder that runs in production. */
const filesIn = (folder: string): string[] =>
  readdirSync(join(ROOT, folder)).flatMap((name) => {
    const path = join(folder, name)
    if (statSync(join(ROOT, path)).isDirectory())
      return name === "testing" ? [] : filesIn(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })

/** The file of this repository that an import names. Null for a package from outside and for what is no code. */
function fileOf(from: string, name: string): string | null {
  const [, own, rest] = /^@ktrader\/([^/]+)(?:\/(.+))?$/.exec(name) ?? []
  const base = name.startsWith(".")
    ? join(dirname(from), name)
    : name.startsWith("@/")
      ? join("apps/web", name.slice(2))
      : own !== undefined
        ? `packages/${own}/src/${rest ?? "index"}`
        : null
  if (base === null) return null
  return (
    [".ts", ".tsx", "/index.ts"]
      .map((end) => base + end)
      .find((path) => existsSync(join(ROOT, path))) ?? null
  )
}

/** These files and everything that runs with them. An import of types alone runs nothing. */
function closure(start: readonly string[]): string[] {
  const files = new Set(start)
  const waiting = [...start]
  for (let path = waiting.pop(); path !== undefined; path = waiting.pop())
    for (const [, types, name, lazy] of codeOf(path).matchAll(
      /^(?:import|export)\s+(type\s)?(?:[^"';]*?\sfrom\s+)?"([^"]+)"|import\("([^"]+)"\)/gm
    )) {
      const file = types ? null : fileOf(path, name ?? lazy ?? "")
      if (file === null || files.has(file)) continue
      files.add(file)
      waiting.push(file)
    }
  return [...files].sort()
}

/** What hands out history and does not ask for whom. */
const RAW =
  /(?<!function )\b(loadDataset|loadEarlierDataset|listDatasets|readDatasets|loadWholeDatasets?|readShard|readCandidateSeriesDay|listPredictions|listTierDays|listTierTotals|listWhaleOrders|listTrials|readOffers|readCandidateTests|newestBenchMoves|listBenchMoves|scoresDocument|setScoresDocument|trackDocument)\(|(?:\brest|\btools\.rest)\.(markets|books|trades|candles|event)\(|\b(?:tools\.|backtest\.)?store\.(read|list)\(|\bdb\b[\s.]*\.(select|execute)\(/g

const rawIn = (path: string): string[] => [
  ...new Set(
    [...codeOf(path).matchAll(RAW)].map(
      ([, reader, rest, file, query]) =>
        reader ??
        (rest ? `rest.${rest}` : file ? `store.${file}` : `db.${query ?? ""}`)
    )
  ),
]

/** The jobs of `packages/live/src/jobs` that write for everybody and answer nobody are not readers, but these files there are. */
const JOB_READERS = [
  "packages/live/src/jobs/readers.ts",
  "packages/live/src/jobs/backtest-history.ts",
]
const isInScope = (path: string): boolean =>
  // Made-up markets for tests and for `?practice`.
  !/\/(testing|e2e)\//.test(path) &&
  (path.startsWith("apps/web/") ||
    (path.startsWith("packages/live/src/") &&
      (!path.startsWith("packages/live/src/jobs/") ||
        JOB_READERS.includes(path))))

/** "sealed": the file itself asks the seal. "open: why" for everything else. */
const READERS: Readonly<
  Record<string, { uses: string[]; seal: "sealed" | `open: ${string}` }>
> = {
  "apps/web/app/api/bot/marks.ts": {
    uses: ["rest.books", "rest.markets"],
    seal: "sealed",
  },
  "apps/web/app/api/bot/newest-entries.ts": {
    uses: ["store.list"],
    seal: "open: the commands of a bot and the changes of the list of bots, no market",
  },
  "apps/web/app/api/bots/summary/summary.ts": {
    uses: ["rest.markets"],
    seal: "open: the contracts that a bot holds now",
  },
  "apps/web/app/reports/ledger.ts": {
    uses: ["rest.markets"],
    seal: "open: the results of the markets that the account itself traded, for what its trades made",
  },
  "apps/web/app/reports/marks.ts": {
    uses: ["rest.candles", "rest.markets"],
    seal: "sealed",
  },
  "apps/web/app/strategies/load.ts": {
    uses: ["listTrials", "loadDataset"],
    seal: "sealed",
  },
  "apps/web/app/strategies/names.ts": {
    uses: ["listTrials"],
    seal: "open: the rule of a backtest, not what it made",
  },
  "apps/web/lib/backtest/server/service.ts": {
    uses: ["listTrials", "readOffers"],
    seal: "sealed",
  },
  "apps/web/server/agent/chats.ts": {
    uses: ["store.list"],
    seal: "open: the owner's own conversations. What an answer holds of a market came through a capability",
  },
  "apps/web/server/artifacts/store.ts": {
    uses: ["store.list"],
    seal: "open: the versions of one report. What it holds of a market came through a capability, asked as an agent",
  },
  "apps/web/server/capabilities/bench-moves.ts": {
    uses: ["listBenchMoves", "newestBenchMoves"],
    seal: "sealed",
  },
  "apps/web/server/capabilities/charts.ts": {
    uses: ["rest.candles", "rest.markets"],
    seal: "sealed",
  },
  "apps/web/server/capabilities/market.ts": {
    uses: ["rest.books", "rest.event", "rest.markets", "rest.trades"],
    seal: "sealed",
  },
  "apps/web/server/capabilities/store.ts": {
    uses: ["store.list"],
    seal: "open: the log of what agents changed. `sealed-changes.ts` withholds results in it",
  },
  "apps/web/server/record/record.ts": {
    uses: ["store.list"],
    seal: "open: who changed what, no market data and no result of a test",
  },
  "apps/web/server/shepherd/store.ts": {
    uses: ["store.list"],
    seal: "open: what woke the shepherd",
  },
  "packages/live/src/bars.ts": {
    uses: ["rest.candles", "rest.markets"],
    seal: "open: what the jobs and the bots load. A capability gets only its list of series",
  },
  "packages/live/src/candidate-door.ts": {
    uses: ["loadDataset"],
    seal: "open: which days are saved, no market of them",
  },
  "packages/live/src/candidate-standing.ts": {
    uses: ["readCandidateTests"],
    seal: "sealed",
  },
  "packages/live/src/capture/day.ts": {
    uses: ["readCandidateSeriesDay"],
    seal: "sealed",
  },
  "packages/live/src/index-days.ts": {
    uses: ["store.list"],
    seal: "open: the coin's index, no contract",
  },
  "packages/live/src/jobs/backtest-history.ts": {
    uses: [
      "loadDataset",
      "loadEarlierDataset",
      "loadWholeDatasets",
      "readShard",
    ],
    seal: "sealed",
  },
  "packages/live/src/jobs/readers.ts": {
    uses: ["listPredictions", "listTierDays", "listWhaleOrders"],
    seal: "sealed",
  },
  "packages/live/src/listing.ts": {
    uses: ["rest.event"],
    seal: "open: the contracts that are on sale now",
  },
  "packages/live/src/news-days.ts": {
    uses: ["store.list"],
    seal: "open: which days have a calendar of scheduled news, no market",
  },
  "packages/live/src/poll.ts": {
    uses: ["rest.books"],
    seal: "open: the order books of this moment",
  },
  "packages/live/src/scores.ts": {
    uses: ["scoresDocument", "setScoresDocument"],
    seal: "sealed",
  },
  "packages/live/src/search/days.ts": {
    uses: ["loadWholeDataset"],
    seal: "sealed",
  },
  "packages/live/src/track.ts": {
    uses: ["store.list", "trackDocument"],
    seal: "sealed",
  },
}

describe("what a capability can read", () => {
  const files = closure(filesIn(CAPABILITIES))
  const readers = files.filter(
    (path) => isInScope(path) && rawIn(path).length > 0
  )

  it("is followed through the app and the packages", () => {
    for (const path of [
      "apps/web/lib/backtest/server/service.ts",
      "apps/web/app/strategies/load.ts",
      "packages/live/src/jobs/readers.ts",
      SEAL,
    ])
      expect(files).toContain(path)
  })

  it("reads history through the seal, or says here why it need not", () => {
    expect(
      Object.fromEntries(readers.map((path) => [path, rawIn(path).sort()])),
      "A file that a capability runs reads market history and is not in READERS, or reads more than it says there. The head of this file says what to do."
    ).toEqual(
      Object.fromEntries(
        Object.entries(READERS).map(([path, { uses }]) => [path, uses])
      )
    )
  })

  it("asks the seal where it says so", () => {
    for (const [path, { seal }] of Object.entries(READERS))
      if (seal === "sealed")
        expect(codeOf(path), path).toMatch(
          /\b(sealedFor|sealedAfter|sealedAfterIn|sealedSeries|isSealedMarket|isSealedTicker|isSealedDay|backtestHistory|candidatesShownTo|benchMovesKept)\(/
        )
  })

  it("is never read as a person or a job", () => {
    for (const path of filesIn(CAPABILITIES))
      // Who wrote a candidate down is compared with "person", which is another thing.
      expect(codeOf(path), path).not.toMatch(/(?<!=== )"(person|job)"/)
    // The one place where the tools of a capability are made.
    const tools = codeOf(`${CAPABILITIES}/tools.ts`)
    expect(tools.match(/caller: "agent"/g)).toHaveLength(2)
    expect(
      filesIn("apps/web/app")
        .concat(filesIn("apps/web/lib"), filesIn("apps/web/server"))
        .filter((path) =>
          (WHO_CHANGED.includes(path)
            ? /(?<!=== |\| |kind: )"person"/
            : /(?<!=== |\| )"person"/
          ).test(codeOf(path))
        )
    ).toEqual(PERSONS)
    expect(files).not.toContain("apps/web/app/flow/kept.ts")
    expect(files).not.toContain("apps/web/app/reports/for-person.ts")
  })
})

/** Here `kind: "person"` says in the record of changes who made one, which is another thing than who reads history. */
const WHO_CHANGED = [
  "apps/web/app/bot/api.ts",
  "apps/web/server/record/giver.ts",
  "apps/web/server/users/bots.ts",
]

/** Who makes a person of the one who asks: routes and pages that let in the signed-in owner and nobody else. */
const PERSONS = [
  "apps/web/app/api/backtest/tools.ts",
  "apps/web/app/api/bot/tools.ts",
  // The Flow page alone. `flow_history` reads `app/flow/history.ts`.
  "apps/web/app/flow/kept.ts",
  "apps/web/app/journal/sources.ts",
  // The Reports page alone. `account_statement` takes `app/reports/tools.ts` as an agent.
  "apps/web/app/reports/for-person.ts",
  "apps/web/app/shepherd/candidates.ts",
  "apps/web/lib/lab/experiments/load.ts",
]

describe("what a bot runs", () => {
  const files = closure(filesIn("apps/bot/src"))

  it("asks the seal as a job alone, for which a past day is open as it was", () => {
    // The saved days that its nightly learning goes by are brought up to date with the code of this job.
    const asks = files.flatMap((path) =>
      path === SEAL
        ? []
        : [...codeOf(path).matchAll(/\bsealedFrom\([^)]*\)/g)].map(([call]) => [
            path,
            call,
          ])
    )
    expect(asks).toEqual([
      ["packages/live/src/jobs/history.ts", 'sealedFrom(series, now, "job")'],
    ])
    // What "job" gives at every moment: `packages/live/src/jobs/seal-agents.test.ts`.
  })

  it("calls no reader that leaves something out for an agent", () => {
    expect(files).toContain("packages/live/src/strategies.ts")
    for (const path of files)
      expect(codeOf(path), path).not.toMatch(
        /(?<!function )\b(readStrategies|readVersionTests|readScores|readSetScores|readTrack|backtestHistory|loadJournal|loadRecentJournal|loadScores|loadFlowHistory|loadWeights|withoutSealed)\(/
      )
  })
})
