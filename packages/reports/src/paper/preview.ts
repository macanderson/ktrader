/** The pages of a report as pictures, from the same marks as its PDF: what comes out of the printer. */
import { toSvg } from "@ktrader/charts/scene"

import { FONTS, frameHtml } from "../frame"
import type { PaperReport } from "./document"

const CSS = `
body{display:grid;gap:14px;justify-items:center;padding:14px;background:#8b949b}
svg{display:block;width:100%;max-width:760px;height:auto;background:#fff;box-shadow:0 1px 6px rgb(0 0 0/.35);font-family:"Ktrader Sans",sans-serif}
text{white-space:pre;text-rendering:geometricPrecision}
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

/**
 * The first page as an SVG for an `<img>`, where no font of the page around it counts. It brings
 * ktrader's, because every word stands where that font puts it, and the white of the paper.
 */
export const pictureSvg = ({ width, height, pages }: PaperReport): string =>
  toSvg({ width, height, marks: pages[0]?.marks ?? [] }).replace(
    /<svg ([^>]*)>/,
    (_, rest: string) =>
      `<svg font-family="Ktrader Sans, sans-serif" ${rest}><style>${FONTS}text{white-space:pre;text-rendering:geometricPrecision;font-kerning:none;font-variant-numeric:tabular-nums}</style><rect width="100%" height="100%" fill="#fff"/>`
  )
