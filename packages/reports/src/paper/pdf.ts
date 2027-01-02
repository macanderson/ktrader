/**
 * Writes the pages of `document.ts` as a PDF, with lines and letters and no picture, and with
 * the font inside. The server makes it, so it is the same file in every browser.
 */
import fontkit from "@pdf-lib/fontkit"
import type { Mark, TextMark } from "@ktrader/charts/scene"
import {
  beginText,
  clip,
  drawSvgPath,
  endPath,
  endText,
  LineCapStyle,
  LineJoinStyle,
  PDFArray,
  PDFDocument,
  type PDFFont,
  PDFName,
  type PDFOperator,
  type PDFPage,
  popGraphicsState,
  pushGraphicsState,
  rectangle,
  rgb,
  setFillingColor,
  setFontAndSize,
  setLineJoin,
  setLineWidth,
  setStrokingColor,
  setTextMatrix,
  setTextRenderingMode,
  showText,
  TextRenderingMode,
} from "pdf-lib"

import type { Page, PaperReport } from "./document"
import { fontBytes, safe, widthOf } from "./measure"

/** From CSS pixels to points. */
const SCALE = 0.75

const colorOf = (hex: string) => {
  const long = /^#[0-9a-f]{3}$/i.test(hex)
    ? [...hex.slice(1)].map((digit) => digit + digit).join("")
    : hex.slice(1)
  const part = (at: number) => parseInt(long.slice(at, at + 2), 16) / 255
  const [red, green, blue] = [part(0), part(2), part(4)]
  if ([red, green, blue].some(Number.isNaN))
    throw new Error(`${hex} is no colour that the paper knows.`)
  return rgb(red, green, blue)
}

interface Face {
  name: PDFName
  /** The same words come again in every row and on every page. */
  encode(text: string): ReturnType<PDFFont["encodeText"]>
}
/** @param key Our own name for it: pdf-lib takes that of the font, which both of ours share. */
function faceOf(font: PDFFont, key: string): Face {
  const known = new Map<string, ReturnType<PDFFont["encodeText"]>>()
  return {
    name: PDFName.of(key),
    encode(text) {
      const before = known.get(text)
      if (before) return before
      const now = font.encodeText(text)
      known.set(text, now)
      return now
    },
  }
}

class Writer {
  private readonly operators: PDFOperator[] = []
  constructor(
    private readonly height: number,
    private readonly faces: { regular: Face; strong: Face }
  ) {}

  private text(mark: TextMark, left: number, top: number): void {
    const { size, anchor, strong = false, halo, color } = mark
    const words = safe(mark.text)
    const wide = anchor === "start" ? 0 : widthOf(words, size, strong)
    const x = left + mark.x - (anchor === "middle" ? wide / 2 : wide)
    const face = strong ? this.faces.strong : this.faces.regular
    const write = (...look: PDFOperator[]): void =>
      void this.operators.push(
        beginText(),
        ...look,
        setFontAndSize(face.name, size * SCALE),
        setTextMatrix(
          ...([1, 0, 0, 1] as const),
          x * SCALE,
          this.height - (top + mark.y) * SCALE
        ),
        showText(face.encode(words)),
        endText()
      )
    if (halo)
      write(
        setTextRenderingMode(TextRenderingMode.Outline),
        setLineWidth(3 * SCALE),
        setLineJoin(LineJoinStyle.Round),
        setStrokingColor(colorOf(halo))
      )
    write(
      setTextRenderingMode(TextRenderingMode.Fill),
      setFillingColor(colorOf(color))
    )
  }

  draw(marks: readonly Mark[], left = 0, top = 0): void {
    for (const mark of marks)
      switch (mark.kind) {
        case "group":
          this.draw(mark.marks, left + mark.by[0], top + mark.by[1])
          break
        case "clip":
          this.operators.push(
            pushGraphicsState(),
            rectangle(
              (left + mark.x) * SCALE,
              this.height - (top + mark.y + mark.height) * SCALE,
              mark.width * SCALE,
              mark.height * SCALE
            ),
            clip(),
            endPath()
          )
          this.draw(mark.marks, left, top)
          this.operators.push(popGraphicsState())
          break
        case "path": {
          const { d, stroke, width = 1, dash, fill, round } = mark
          if (!stroke && !fill) break
          this.operators.push(
            pushGraphicsState(),
            ...(round ? [setLineJoin(LineJoinStyle.Round)] : []),
            ...drawSvgPath(d, {
              x: left * SCALE,
              y: this.height - top * SCALE,
              scale: SCALE,
              color: fill ? colorOf(fill) : undefined,
              borderColor: stroke ? colorOf(stroke) : undefined,
              borderWidth: stroke ? width : 0,
              borderLineCap: round ? LineCapStyle.Round : LineCapStyle.Butt,
              ...(dash?.length && { borderDashArray: [...dash] }),
            }),
            popGraphicsState()
          )
          break
        }
        case "text":
          this.text(mark, left, top)
      }
  }

  end = (page: PDFPage): void => page.pushOperators(...this.operators)
}

/** Makes the lines of the contents lead to their pages. */
function addLinks(pdf: PDFDocument, page: PDFPage, { links }: Page): void {
  if (links.length === 0) return
  const all = PDFArray.withContext(pdf.context)
  for (const { x, y, width, height, to } of links) {
    const top = page.getHeight() - y * SCALE
    const target = pdf.getPage(to - 1)
    all.push(
      pdf.context.register(
        pdf.context.obj({
          ...{ Type: "Annot", Subtype: "Link", Border: [0, 0, 0] },
          Rect: [x * SCALE, top - height * SCALE, (x + width) * SCALE, top],
          Dest: [target.ref, "Fit"],
        })
      )
    )
  }
  page.node.set(PDFName.of("Annots"), all)
}

export async function pdfOf(report: PaperReport): Promise<Uint8Array> {
  const pdf = await PDFDocument.create()
  pdf.registerFontkit(fontkit)
  pdf.setTitle(report.title, { showInWindowTitleBar: true })
  pdf.setCreator("ktrader")
  pdf.setProducer("ktrader")
  pdf.setLanguage("en-US")
  const made = new Date(report.madeTs)
  pdf.setCreationDate(made)
  pdf.setModificationDate(made)
  const embed = (strong: boolean): Promise<PDFFont> =>
    pdf.embedFont(fontBytes(strong), {
      subset: true,
      // Each letter as it is measured: none joined to the next one.
      features: { liga: false, clig: false, calt: false },
    })
  const [regular, strong] = [await embed(false), await embed(true)]
  const faces = {
    regular: faceOf(regular, "Regular"),
    strong: faceOf(strong, "Strong"),
  }
  const sheets = report.pages.map((page) => {
    const sheet = pdf.addPage([report.width * SCALE, report.height * SCALE])
    sheet.node.setFontDictionary(faces.regular.name, regular.ref)
    sheet.node.setFontDictionary(faces.strong.name, strong.ref)
    const writer = new Writer(report.height * SCALE, faces)
    writer.draw(page.marks)
    writer.end(sheet)
    return { page, sheet }
  })
  for (const { page, sheet } of sheets) addLinks(pdf, sheet, page)
  return pdf.save()
}
