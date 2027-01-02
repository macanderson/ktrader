/**
 * An artifact: a report that the agent made and that stays in the owner's library. People read
 * "report" for it, and code says `artifact`, because "report" is a bot's or the statement's.
 *
 * `artifactInput` is what an agent sends: blocks that name their data. `Artifact` is what is
 * saved and what `@ktrader/reports` draws, for the screen and for paper: the same blocks with every
 * number filled in as words, so that an old report never changes. Saved ones are read forever:
 * a later field is optional, and what is left out means what it meant before.
 */
import { z } from "zod"

import { ARTIFACT_KINDS, type ArtifactKind } from "./artifact-kind"
import type { Chart } from "./chart"

/** The letters of all blocks of one report. About 30 pages of text. */
export const MOST_ARTIFACT_LETTERS = 90_000
export const MOST_BLOCKS = 80
export const MOST_COLUMNS = 12
export const MOST_TABLE_ROWS = 1_000
export const LONGEST_ARTIFACT_TITLE = 120

export const VALUE_UNITS = [
  "dollars",
  "profit",
  "cents",
  "percent",
  "number",
  "time",
  "day",
  "words",
] as const
export type ValueUnit = (typeof VALUE_UNITS)[number]

const title = z.string().trim().min(1).max(LONGEST_ARTIFACT_TITLE)
const above = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .optional()
  .describe("A line above it.")
const label = z.string().trim().min(1).max(60)

const source = z
  .strictObject({
    tool: z
      .string()
      .max(60)
      .describe("A tool that reads, such as bot_report or account_statement."),
    input: z
      .record(z.string(), z.unknown())
      .default({})
      .describe("What that tool is called with."),
  })
  .describe(
    "The server calls this tool again and takes the values from its answer. Call it yourself first to see the names of its fields."
  )
const field = z
  .string()
  .min(1)
  .max(120)
  .describe('The way to a value, with dots: "trades.netDollars".')
const unit = z
  .enum(VALUE_UNITS)
  .optional()
  .describe(
    "Left out, the name of the field says it: one that ends in Dollars, Cents or Percent, or holds a time. profit is dollars with a sign."
  )

/** A block that stands for itself. */
const newBlocks = [
  z.strictObject({
    type: z.literal("heading"),
    text: title,
    level: z
      .union([z.literal(1), z.literal(2)])
      .default(1)
      .describe("1 begins a section, 2 a part of it."),
  }),
  z.strictObject({
    type: z.literal("text"),
    text: z
      .string()
      .trim()
      .min(1)
      .max(8_000)
      .describe(
        'Plain text. An empty line begins a paragraph, "- " at the start of a line an entry of a list, and **two stars** make words bold. Nothing else is formatted.'
      ),
  }),
  z.strictObject({
    type: z.literal("note"),
    text: z.string().trim().min(1).max(1_500),
    tone: z.enum(["plain", "caution"]).default("plain"),
  }),
  z.strictObject({
    type: z.literal("figures"),
    title: above,
    source,
    items: z
      .array(z.strictObject({ label, field, unit }))
      .min(1)
      .max(12)
      .describe("Key figures, the most important one first."),
  }),
  z.strictObject({
    type: z.literal("table"),
    title: above,
    source,
    list: z
      .string()
      .max(120)
      .describe(
        'The way to the list in the answer, with dots: "byDay". Each entry is a row. Empty when the answer itself is the list.'
      ),
    columns: z
      .array(z.strictObject({ label, field, unit }))
      .min(1)
      .max(MOST_COLUMNS),
    most: z
      .int()
      .min(1)
      .max(MOST_TABLE_ROWS)
      .default(200)
      .describe("The first so many rows. The report says how many are left."),
  }),
  z.strictObject({
    type: z.literal("chart"),
    chart: z
      .looseObject({ title })
      .describe(
        "The input of chart_draw, with panes or figure. The server fills in the numbers."
      ),
  }),
  z.strictObject({
    type: z.literal("given_figures"),
    title: above,
    items: z
      .array(z.strictObject({ label, value: z.string().trim().min(1).max(40) }))
      .min(1)
      .max(12)
      .describe(
        "Only for numbers that you worked out yourself and no tool has. The report says so."
      ),
  }),
  z.strictObject({
    type: z.literal("given_table"),
    title: above,
    columns: z
      .array(
        z.strictObject({
          label,
          isNumber: z.boolean().default(false).describe("Aligned right."),
        })
      )
      .min(1)
      .max(MOST_COLUMNS),
    rows: z
      .array(z.array(z.string().max(300)).min(1).max(MOST_COLUMNS))
      .min(1)
      .max(200)
      .describe(
        "Only for what you worked out or wrote yourself and no tool has, such as a comparison in words. The report says so."
      ),
  }),
] as const
const newBlock = z.discriminatedUnion("type", newBlocks)
export type BlockAsked = z.output<typeof newBlock>

const blockName = z
  .string()
  .regex(/^b\d{1,4}$/)
  .describe("The id of a block, from artifact_read.")
const anyBlock = z.discriminatedUnion("type", [
  ...newBlocks,
  z.strictObject({
    type: z.literal("keep"),
    block: blockName,
  }),
  z.strictObject({
    type: z.literal("again"),
    block: blockName,
  }),
])
export type RevisedBlock = z.output<typeof anyBlock>

const isShort = (blocks: readonly unknown[]): boolean =>
  JSON.stringify(blocks).length <= MOST_ARTIFACT_LETTERS
const TOO_LONG = `The blocks hold more than ${MOST_ARTIFACT_LETTERS} letters. Write less, or make two reports.`

const kind = z
  .enum(ARTIFACT_KINDS)
  .describe("The owner filters the library by it.")
const period = z
  .string()
  .trim()
  .min(1)
  .max(80)
  .describe('The time that it is about, in words: "December 2026".')
const cover = z
  .boolean()
  .describe(
    "Only when the owner asked for a cover page with a table of contents, or for none. Left out, a report of 3 pages or more gets one when it is printed."
  )

export const artifactInput = z.strictObject({
  title,
  kind,
  period: period.optional(),
  cover: cover.optional(),
  blocks: z
    .array(newBlock)
    .min(1)
    .max(MOST_BLOCKS)
    .refine(isShort, TOO_LONG)
    .describe(
      "From top to bottom. Do not repeat the title, the time or the date: the report has them."
    ),
})

export const artifactId = z
  .string()
  .regex(/^[A-Za-z0-9][\w-]{0,63}$/)
  .describe("The id of a report, from artifact_list.")

export const artifactRevision = z.strictObject({
  id: artifactId,
  title: title.optional(),
  kind: kind.optional(),
  period: period.nullable().optional().describe("null takes it away."),
  cover: cover.nullable().optional(),
  blocks: z
    .array(anyBlock)
    .min(1)
    .max(MOST_BLOCKS)
    .refine(isShort, TOO_LONG)
    .optional()
    .describe(
      "The whole report from top to bottom, and what is not named is gone. keep leaves a block as it is, with its old numbers. again reads the numbers of a block anew. Left out, all blocks stay as they are."
    ),
})

/* ---- What is saved, and what is drawn. */

/** Where the values of a block come from. */
export interface BlockOrigin {
  /** What was read, in words. Null for what the agent wrote or worked out itself. */
  source: string | null
  /** When it was read, in epoch ms. Null for what was not read. */
  readTs: number | null
  /** What could not be read, in the words of the tool. Left out when all was there. */
  lacks?: string[]
}

export interface RowsOf {
  /** The ticker of each row, null for one that is about no market. */
  markets: (string | null)[]
  /** The column that counts on from row to row, such as a balance: it gives away a row that is left out. */
  countsOn?: number
}

export type ArtifactBlock = { id: string } & (
  | { type: "heading"; text: string; level: 1 | 2 }
  | { type: "text"; text: string }
  | { type: "note"; text: string; tone: "plain" | "caution" }
  | {
      type: "figures"
      title: string | null
      items: { label: string; value: string }[]
      origin: BlockOrigin
    }
  | {
      type: "table"
      title: string | null
      columns: { label: string; isNumber: boolean }[]
      rows: string[][]
      /** How many rows the source had besides. */
      left: number
      origin: BlockOrigin
      /** For rows that are each about one market. Nothing draws it: what an agent reads goes by it. */
      rowsOf?: RowsOf
    }
  | { type: "chart"; chart: Chart }
)

/** One version of a report with all that it shows. */
export interface Artifact {
  title: string
  kind: ArtifactKind
  period: string | null
  /** Whose it is, for the title page. */
  account: string | null
  /** What the owner asked the agent for. Null leaves it to the length of the report. */
  cover: boolean | null
  /** What every page says, for a report that could be taken for something else: "Paper account, simulated trades". Left out: nothing. */
  mark?: string
  /** When this version was made, in epoch ms. */
  madeTs: number
  blocks: ArtifactBlock[]
}

/** A report in the chat: enough to show a card and to open it. */
export interface ArtifactCard {
  id: string
  version: number
  title: string
  kind: ArtifactKind
  period: string | null
  madeTs: number
}
