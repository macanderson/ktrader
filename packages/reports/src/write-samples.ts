/**
 * Writes the sample reports into a folder, to look at: `pnpm --filter @ktrader/reports samples <folder>`.
 * For each a PDF, its preview and its page for a screen.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"

import { paperOf } from "./paper/document"
import { pdfOf } from "./paper/pdf"
import { previewHtml } from "./paper/preview"
import { SAMPLE_REPORTS } from "./samples"
import { screenHtml } from "./screen"

const [folder] = process.argv.slice(2)
if (!folder) throw new Error("Name the folder to write to.")
mkdirSync(folder, { recursive: true })
for (const [name, report] of Object.entries(SAMPLE_REPORTS)) {
  const paper = paperOf(report)
  writeFileSync(join(folder, `${name}.pdf`), await pdfOf(paper))
  writeFileSync(join(folder, `${name}-preview.html`), previewHtml(paper))
  for (const ink of ["light", "dark"] as const)
    writeFileSync(
      join(folder, `${name}-${ink}.html`),
      screenHtml(report, ink)
    )
  console.log(
    `${name}: ${paper.ownPages} pages, ${paper.pages.length} with the cover`
  )
}
