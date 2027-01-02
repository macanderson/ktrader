/** The pages of a report as pictures, from the same marks as its PDF: what comes out of the printer. */
import { toSvg } from "@ktrader/charts/scene"

import { frameHtml } from "../frame"
import type { PaperReport } from "./document"

const CSS = `
body{display:grid;gap:14px;justify-items:center;padding:14px;background:#8b949b}
svg{display:block;width:100%;max-width:760px;height:auto;background:#fff;box-shadow:0 1px 6px rgb(0 0 0/.35);font-family:"Ktrader Sans",sans-serif}
text{white-space:pre}
`

export const previewHtml = ({
  title,
  width,
  height,
  pages,
}: PaperReport): string =>
  frameHtml({
    title,
    css: CSS,
    body: pages
      .map(({ marks }, at) =>
        toSvg({ width, height, marks }, `Page ${at + 1} of ${pages.length}`)
      )
      .join(""),
  })
