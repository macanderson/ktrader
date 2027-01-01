/**
 * The variables at a terminal. `README.md` beside `@ktrader/core/variables` has an example.
 *
 *   pnpm --silent --filter @ktrader/live variables describe --settings settings.json
 *   pnpm --silent --filter @ktrader/live variables fill --settings settings.json \
 *     --from 2030-01-01 --until 2030-01-02 --tallies old.json --save-tallies new.json < rows > second
 *
 * Rows come in and go out as one JSON object a line (`JSONEachRow`). It reaches no store by itself.
 * Rows of sealed markets are left out (`without-sealed.ts`), and `sealedRowsLeftOut` counts them.
 */
import { once } from "node:events"
import { readFileSync, writeFileSync } from "node:fs"
import { createInterface } from "node:readline"
import { parseArgs } from "node:util"

import type { DayTally } from "@ktrader/core/variables/past"
import { createRegistry } from "@ktrader/core/variables/registry"
import type { VariableSettings } from "@ktrader/core/variables/settings"

import type { LakeRow } from "./lake-events"
import { describe, fillSecondTable } from "./second-table"
import { withoutSealed } from "./without-sealed"

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    settings: { type: "string" },
    from: { type: "string" },
    until: { type: "string" },
    tallies: { type: "string" },
    "save-tallies": { type: "string" },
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

async function* rowsOf(input: NodeJS.ReadableStream): AsyncGenerator<LakeRow> {
  for await (const line of createInterface({ input, crlfDelay: Infinity }))
    if (line !== "") yield JSON.parse(line) as LakeRow
}

async function main(): Promise<void> {
  // `createRegistry` checks what the file holds.
  const registry = createRegistry(
    readJson(need("settings")) as VariableSettings
  )
  const [command] = positionals
  if (command === "describe") {
    for (const one of describe(registry))
      process.stdout.write(`${JSON.stringify(one)}\n`)
    return
  }
  if (command !== "fill") throw new Error("Say `describe` or `fill`.")
  const out = need("save-tallies")
  let sealedRowsLeftOut = 0
  const rows = withoutSealed(rowsOf(process.stdin), "agent", () => {
    sealedRowsLeftOut++
  })
  const { tallies, ...told } = await fillSecondTable(rows, {
    registry,
    from: midnight(need("from")),
    until: midnight(need("until")),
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
