/**
 * Gives a past day its calendar out of a backup of "jobs/news.json" that was made on that day:
 *
 *   DOCUMENTS_BUCKET=<name> AWS_REGION=us-east-2 pnpm --filter @ktrader/live \
 *     news-day 2026-12-31 <file>
 *
 * It refuses a copy that does not prove what held at the day's midnight (`keepDayFromCopy`).
 * The history job then gives the calendar to the saved days by itself.
 */
import { readFile } from "node:fs/promises"

import { getDocuments } from "@ktrader/db"

import { keepDayFromCopy } from "./jobs/news"

const [day = "", file = ""] = process.argv.slice(2)
const begins = Date.parse(`${day}T00:00:00Z`)
const store = getDocuments()
if (Number.isNaN(begins) || !file || store.kind !== "s3")
  throw new Error("Give a day, a file, and DOCUMENTS_BUCKET.")
const copy: unknown = JSON.parse(await readFile(file, "utf8"))
const problem = await keepDayFromCopy(store, begins / 86_400_000, copy)
if (problem) throw new Error(problem)
process.stdout.write(`The calendar of ${day} is kept.\n`)
