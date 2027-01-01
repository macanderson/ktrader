/**
 * Copies the SQL of every migration into src/migrations.ts. A bundled app has no
 * migrations folder to read, so the statements travel inside the code instead.
 * Run it after `npx drizzle-kit generate`.
 */
import { readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dirname, "..")
/** @param {string} path below the migrations folder */
const read = (path) => readFileSync(join(root, "migrations", path), "utf8")
/** @param {string} text */
const escape = (text) => text.replace(/\\|`|\$\{/g, "\\$&")

/** @type {{ entries: { tag: string, when: number }[] }} */
const journal = JSON.parse(read("meta/_journal.json"))

const migrations = journal.entries.map(
  ({ tag, when }) => `  {
    tag: "${tag}",
    when: ${when},
    sql: \`${escape(read(`${tag}.sql`))}\`,
  },
`
)

writeFileSync(
  join(root, "src/migrations.ts"),
  `// Written by scripts/embed-migrations.mjs from the migrations folder. Do not edit.

export interface Migration {
  tag: string
  /** Epoch milliseconds. Migrations are applied in this order. */
  when: number
  sql: string
}

export const MIGRATIONS: readonly Migration[] = [
${migrations.join("")}]
`
)
