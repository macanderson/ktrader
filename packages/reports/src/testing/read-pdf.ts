/** The words of a PDF of ours, page by page, as a reader that searches or copies finds them. */
import { inflateSync } from "node:zlib"

import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib"

const textOf = (stream: unknown): string => {
  if (!(stream instanceof PDFRawStream)) throw new Error("No stream")
  const bytes = stream.getContents()
  return Buffer.from(
    stream.dict.has(PDFName.of("Filter")) ? inflateSync(bytes) : bytes
  ).toString("latin1")
}

export interface ReadPage {
  words: string[]
  /** The pages that a click leads to, counted from 1. */
  links: number[]
  /** In points. */
  size: { width: number; height: number }
}

export async function readPdf(bytes: Uint8Array): Promise<{
  title: string | undefined
  pages: ReadPage[]
}> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false })
  const pages = pdf.getPages()
  return {
    title: pdf.getTitle(),
    pages: pages.map((page) => {
      const { node } = page
      const fonts = node.Resources()?.lookup(PDFName.of("Font"), PDFDict)
      const signs = new Map<string, Map<string, string>>()
      for (const [name] of fonts?.entries() ?? []) {
        const map = textOf(
          fonts?.lookup(name, PDFDict).lookup(PDFName.of("ToUnicode"))
        )
        signs.set(
          name.asString(),
          new Map(
            [...map.matchAll(/<([0-9a-f]{4})>\s*<([0-9a-f]+)>/gi)].map(
              ([, code = "", sign = ""]) => [
                code.toLowerCase(),
                Buffer.from(sign, "hex").swap16().toString("utf16le"),
              ]
            )
          )
        )
      }
      const contents = node.Contents()
      const streams =
        contents instanceof PDFArray
          ? contents.asArray().map((ref) => pdf.context.lookup(ref))
          : [contents]
      const words = [
        ...streams
          .map(textOf)
          .join("\n")
          .matchAll(/(\/\w+) [\d.]+ Tf[^<]*<([0-9a-f]*)> Tj/gi),
      ].map(([, font = "", codes = ""]) =>
        (codes.toLowerCase().match(/.{4}/g) ?? [])
          .map((code) => signs.get(font)?.get(code) ?? "\ufffd")
          .join("")
      )
      const links = (node.Annots()?.asArray() ?? []).map((ref) => {
        const target = pdf.context
          .lookup(ref, PDFDict)
          .lookup(PDFName.of("Dest"), PDFArray)
          .get(0)
        return pages.findIndex((one) => one.ref === target) + 1
      })
      return { words, links, size: page.getSize() }
    }),
  }
}
