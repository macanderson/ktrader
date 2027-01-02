/**
 * Fills in a report: what an agent asked for becomes what is saved. Every value of a source comes
 * from a tool that the server calls itself, so no number in a report passed through a model,
 * and what the agent wrote or worked out says so.
 */
import type {
  Artifact,
  ArtifactBlock,
  BlockAsked,
  BlockOrigin,
  RevisedBlock,
} from "@ktrader/capabilities/artifact"
import type { Chart } from "@ktrader/capabilities/chart"

import type { Answer } from "../http"

import { fieldsOf, isNumeric, unitOf, valueAt, wordsOf } from "./values"

export interface Sources {
  /** Calls a tool that reads, as whoever makes the report. */
  read(
    tool: string,
    input: Readonly<Record<string, unknown>>
  ): Promise<Answer<{ value: unknown; title: string; readTs: number }>>
  draw(asked: Readonly<Record<string, unknown>>): Promise<Answer<Chart>>
}

const no = (error: string): Extract<Answer<never>, { ok: false }> => ({
  ok: false,
  status: 400,
  refusal: { reason: "bad_input", error },
})
const yes = <T>(value: T): Answer<T> => ({ ok: true, value })

type Body<T = ArtifactBlock> = T extends unknown ? Omit<T, "id"> : never

const GIVEN: BlockOrigin = { source: null, readTs: null }

/** Which tool a value comes from and what it was asked: `"Read a bot's trades" (bot: paper)`. */
function sourceOf(
  title: string,
  input: Readonly<Record<string, unknown>>
): string {
  const asked = Object.entries(input).flatMap(([name, value]) =>
    typeof value === "object" ? [] : [`${name}: ${String(value)}`]
  )
  return `"${title}"${asked.length > 0 ? ` (${asked.join(", ")})` : ""}`
}

/**
 * What a tool says that it could not read, or that the seal keeps from an agent
 * (`sealedNote` of `@ktrader/live/jobs/seal`). A report that is silent about it would look whole.
 */
function lacksOf(answer: unknown): { lacks?: string[] } {
  const said = ["sealed", "problem", "problems"]
    .flatMap((field) => valueAt(answer, field))
    .filter((one): one is string => typeof one === "string" && one !== "")
  return said.length > 0 ? { lacks: said } : {}
}

async function fillOne(
  block: BlockAsked,
  sources: Sources
): Promise<Answer<Body>> {
  switch (block.type) {
    case "heading":
    case "text":
    case "note":
      return yes(block)
    case "chart": {
      const drawn = await sources.draw(block.chart)
      return drawn.ok ? yes({ type: "chart", chart: drawn.value }) : drawn
    }
    case "given_figures":
      return yes({
        ...{ type: "figures", title: block.title ?? null },
        ...{ items: block.items, origin: GIVEN },
      })
    case "given_table": {
      const wide = block.columns.length
      const uneven = block.rows.findIndex(({ length }) => length !== wide)
      if (uneven !== -1)
        return no(
          `Row ${uneven + 1} has ${block.rows[uneven]?.length} cells, and there are ${wide} columns.`
        )
      return yes({
        ...{ type: "table", title: block.title ?? null, left: 0 },
        ...{ columns: block.columns, rows: block.rows, origin: GIVEN },
      })
    }
    case "figures": {
      const { tool, input } = block.source
      const read = await sources.read(tool, input)
      if (!read.ok) return read
      const { value: answer, title, readTs } = read.value
      const items: { label: string; value: string }[] = []
      for (const { label, field, unit } of block.items) {
        const value = valueAt(answer, field)
        const words = value === undefined ? null : wordsOf(value, field, unit)
        if (words === null) return no(notThere(tool, field, value, answer))
        items.push({ label, value: words })
      }
      return yes({
        ...{ type: "figures", title: block.title ?? null, items },
        origin: {
          ...{ source: sourceOf(title, input), readTs },
          ...lacksOf(answer),
        },
      })
    }
    case "table": {
      const { tool, input } = block.source
      const read = await sources.read(tool, input)
      if (!read.ok) return read
      const { value: answer, title, readTs } = read.value
      const list = valueAt(answer, block.list)
      if (!Array.isArray(list))
        return no(
          `${tool} has no list at "${block.list}". It has: ${fieldsOf(answer)
            .filter((one) => one.endsWith("(a list)"))
            .join(", ")}.`
        )
      const shown: unknown[] = list.slice(0, block.most)
      const rows: string[][] = shown.map(() => [])
      const columns: { label: string; isNumber: boolean }[] = []
      for (const { label, field, unit } of block.columns) {
        const values = shown.map((row) => valueAt(row, field))
        // One row may lack it. When all do, the name is wrong.
        if (values.length > 0 && values.every((one) => one === undefined))
          return no(notThere(tool, field, undefined, shown[0]))
        const first = values.find((one) => one !== null && one !== undefined)
        const inThis = unit ?? unitOf(field, first)
        for (const [at, value] of values.entries()) {
          const words = wordsOf(value, field, inThis)
          if (words === null) return no(notThere(tool, field, value, shown[at]))
          rows[at]?.push(words)
        }
        columns.push({ label, isNumber: isNumeric(inThis) })
      }
      return yes({
        ...{ type: "table", title: block.title ?? null, columns, rows },
        left: list.length - shown.length,
        origin: {
          ...{ source: sourceOf(title, input), readTs },
          ...lacksOf(answer),
        },
      })
    }
  }
}

const notThere = (
  tool: string,
  field: string,
  value: unknown,
  from: unknown
): string =>
  value === undefined
    ? `${tool} has nothing at "${field}". It has: ${fieldsOf(from).join(", ")}.`
    : `"${field}" of ${tool} is no single value. It has: ${fieldsOf(value, field).join(", ")}.`

/** A problem with the number of its block in front, counted as a person counts. */
const inBlock = (
  at: number,
  problem: Extract<Answer<never>, { ok: false }>
): Answer<never> => ({
  ...problem,
  refusal: {
    ...problem.refusal,
    error: `Block ${at + 1}: ${problem.refusal.error}`,
  },
})

/**
 * @param blocks What was asked for, from top to bottom.
 * @param before The version that a revision starts from, with what each of its blocks was asked for.
 */
export async function fillBlocks(
  blocks: readonly RevisedBlock[],
  sources: Sources,
  before: readonly SavedBlock[] = []
): Promise<Answer<SavedBlock[]>> {
  const used = before.map(({ id }) => Number(id.slice(1)))
  let last = Math.max(0, ...used)
  const filled: SavedBlock[] = []
  for (const [at, block] of blocks.entries()) {
    if (block.type !== "keep" && block.type !== "again") {
      const one = await fillOne(block, sources)
      if (!one.ok) return inBlock(at, one)
      last += 1
      filled.push({ id: `b${last}`, ...one.value, asked: askedOf(block) })
      continue
    }
    const kept = before.find(({ id }) => id === block.block)
    if (!kept)
      return inBlock(
        at,
        no(
          `There is no block ${block.block}. There are: ${before.map(({ id }) => id).join(", ")}.`
        )
      )
    if (filled.some(({ id }) => id === kept.id))
      return inBlock(at, no(`${kept.id} is in the report twice.`))
    if (block.type === "keep" || !kept.asked) {
      filled.push(kept)
      continue
    }
    const one = await fillOne(kept.asked, sources)
    if (!one.ok) return inBlock(at, one)
    filled.push({ id: kept.id, ...one.value, asked: kept.asked })
  }
  return yes(filled)
}

/** A block that can be read again keeps what it was asked for. The template never sees it. */
export type SavedBlock = ArtifactBlock & { asked?: BlockAsked }
export type SavedArtifact = Omit<Artifact, "blocks"> & { blocks: SavedBlock[] }

const askedOf = (block: BlockAsked): BlockAsked | undefined =>
  block.type === "figures" || block.type === "table" || block.type === "chart"
    ? block
    : undefined

/** The first words of it, for the list. */
export function beginningOf(blocks: readonly ArtifactBlock[]): string {
  const said = blocks.flatMap((block) =>
    block.type === "text" || block.type === "note" ? [block.text] : []
  )[0]
  const words = (said ?? "")
    .replaceAll("**", "")
    .replace(/^\s*- /gm, "")
    .replace(/\s+/g, " ")
    .trim()
  return words.length > 240 ? `${words.slice(0, 239).trimEnd()}…` : words
}
