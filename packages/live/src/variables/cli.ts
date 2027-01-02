/**
 * The variables at a terminal. `README.md` beside `@ktrader/core/variables` has an example.
 *
 *   pnpm --silent --filter @ktrader/live variables describe --settings settings.json
 *   pnpm --silent --filter @ktrader/live variables fill --settings settings.json \
 *     --from 2030-01-01 --until 2030-01-02 --tallies old.json --save-tallies new.json < rows > second
 *
 *   DOCUMENTS_BUCKET=... AWS_REGION=... pnpm --silent --filter @ktrader/live variables nightly --days 3
 *
 *   DOCUMENTS_BUCKET=... AWS_REGION=... pnpm --silent --filter @ktrader/live variables configure --settings kept.json
 *   DOCUMENTS_BUCKET=... AWS_REGION=... pnpm --silent --filter @ktrader/live variables forget --registry 0123456789abcdef
 *
 * `configure` says what `nightly` keeps: `{"variables": VariableSettings, "assets": TalliedAsset[]}`. The assets take the
 * place of those before. The variables come beside the registries that are there, because a bot may read one of them.
 * `forget` ends the tallies of one that no bot reads any more. Both print the registries that are kept then.
 * `nightly` keeps the tallies of finished days in the document store (`nightly.ts`), and asks the lake by itself with the
 * role of the judge. It ends with 1 when something is wrong. `describe` and `fill` reach no store.
 * Rows come in and go out as one JSON object a line (`JSONEachRow`).
 * `--start 2029-12-31T23:00:00Z` of `fill`: when the books and trades begin that it gets, if what was said of contracts and
 * their minute bars begin long before (`startTs` in `second-table.ts`).
 * Rows of sealed markets are left out (`without-sealed.ts`), and `sealedRowsLeftOut` counts them.
 */
import { once } from "node:events"
import { readFileSync, writeFileSync } from "node:fs"
import { createInterface } from "node:readline"
import { parseArgs } from "node:util"

import type { DayTally } from "@ktrader/core/variables/past"
import { createRegistry } from "@ktrader/core/variables/registry"
import type { VariableSettings } from "@ktrader/core/variables/settings"
import { openDocuments } from "@ktrader/db"
import type { DocumentStore } from "@ktrader/db"

import { lakeAt } from "./ask-lake"
import { parseLakeRow } from "./lake-events"
import type { LakeRow } from "./lake-events"
import { keepTallies } from "./nightly"
import { describe, fillSecondTable } from "./second-table"
import { folderOf, forgetRegistry, keepRegistry } from "./tallies"
import { withoutSealed } from "./without-sealed"

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    settings: { type: "string" },
    from: { type: "string" },
    until: { type: "string" },
    start: { type: "string" },
    tallies: { type: "string" },
    "save-tallies": { type: "string" },
    days: { type: "string" },
    registry: { type: "string" },
  },
})

const need = (name: keyof typeof values): string => {
  const value = values[name]
  if (value === undefined) throw new Error(`Add --${name}.`)
  return value
}
const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(path, "utf8"))
const midnight = (day: string): number => {
  const ts = Date.parse(`${day}T00:00:00Z`)
  if (Number.isNaN(ts)) throw new Error(`Write the day like 2030-01-01: ${day}`)
  return ts
}

const startOf = (time: string): number => {
  const ts = Date.parse(time)
  // Without a zone it would be a time of this machine.
  if (Number.isNaN(ts) || !time.endsWith("Z"))
    throw new Error(`Write the start like 2029-12-31T23:00:00Z: ${time}`)
  return ts
}

async function* rowsOf(input: NodeJS.ReadableStream): AsyncGenerator<LakeRow> {
  for await (const line of createInterface({ input, crlfDelay: Infinity }))
    if (line !== "") yield parseLakeRow(line)
}

function openStore(): DocumentStore {
  const store = openDocuments(process.env)
  if (store.kind === "memory")
    throw new Error("Set DOCUMENTS_BUCKET and AWS_REGION: tallies are kept.")
  return store
}

async function nightly(): Promise<void> {
  const store = openStore()
  const most = Number(values.days ?? "3")
  if (!Number.isInteger(most) || most < 1)
    throw new Error("--days is a whole number above 0.")
  const kept = await keepTallies(
    { store, lake: lakeAt() },
    { now: Date.now(), most, say: (line) => process.stderr.write(`${line}\n`) }
  )
  process.stdout.write(`${JSON.stringify(kept)}\n`)
  if (kept !== "off" && kept.problems.length > 0) process.exitCode = 1
}

async function main(): Promise<void> {
  const [command] = positionals
  if (command === "nightly") return nightly()
  if (command === "configure" || command === "forget") {
    const store = openStore()
    const now = Date.now()
    const { registries } =
      command === "forget"
        ? await forgetRegistry(store, need("registry"), now)
        : await keepRegistry(
            store,
            readJson(need("settings")) as Parameters<typeof keepRegistry>[1],
            now
          )
    for (const one of registries)
      process.stdout.write(
        `${JSON.stringify({ registry: folderOf(one), id: one.id })}\n`
      )
    return
  }
  // `createRegistry` checks what the file holds.
  const registry = createRegistry(
    readJson(need("settings")) as VariableSettings
  )
  if (command === "describe") {
    for (const one of describe(registry))
      process.stdout.write(`${JSON.stringify(one)}\n`)
    return
  }
  if (command !== "fill")
    throw new Error(
      "Say `describe`, `fill`, `configure`, `forget` or `nightly`."
    )
  const out = need("save-tallies")
  let sealedRowsLeftOut = 0
  const rows = withoutSealed(rowsOf(process.stdin), "agent", () => {
    sealedRowsLeftOut++
  })
  const { tallies, ...told } = await fillSecondTable(rows, {
    registry,
    from: midnight(need("from")),
    until: midnight(need("until")),
    ...(values.start !== undefined && { startTs: startOf(values.start) }),
    tallies:
      values.tallies === undefined
        ? []
        : (readJson(values.tallies) as DayTally[]),
    async write(row) {
      if (!process.stdout.write(`${JSON.stringify(row)}\n`))
        await once(process.stdout, "drain")
    },
  })
  writeFileSync(out, JSON.stringify(tallies))
  // Counts only: a log may hold no price.
  process.stderr.write(
    `${JSON.stringify({ registry: registry.id, ...told, sealedRowsLeftOut })}\n`
  )
}

main().catch((error: unknown) => {
  process.stderr.write(
    `${error instanceof Error ? error.message : String(error)}\n`
  )
  process.exitCode = 1
})
