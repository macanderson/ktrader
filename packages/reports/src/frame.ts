/**
 * A page that stands by itself in a frame: what a report looks like on a screen, and the
 * pictures of its pages before it is printed.
 *
 * It is shut off from the app three times. `SANDBOX` gives the frame an origin of its own, so
 * it has no cookies, no storage, no session and no way into the page around it. The policy in
 * its head lets it load and ask for nothing at all. And only the one script whose hash is named
 * there runs, so words that somebody smuggled in as a script stay words. All text is escaped
 * besides.
 */
import { createHash } from "node:crypto"

import { escaped } from "@ktrader/charts/scene"

import { REGULAR_WOFF2, STRONG_WOFF2 } from "./fonts/files"

/** What the frame around `frameHtml` may do. Never add `allow-same-origin`. */
export const SANDBOX = "allow-scripts allow-downloads"

const policyOf = (script: string): string =>
  [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "font-src data:",
    "img-src data: blob:",
    `script-src ${script === "" ? "'none'" : `'sha256-${createHash("sha256").update(script).digest("base64")}'`}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ")

const face = (weight: number, font: string): string =>
  `@font-face{font-family:"Ktrader Sans";font-weight:${weight};src:url(data:font/woff2;base64,${font}) format("woff2")}`
const FONTS = `${face(400, REGULAR_WOFF2)}${face(600, STRONG_WOFF2)}`

export const frameHtml = ({
  title,
  css,
  body,
  script = "",
}: {
  title: string
  css: string
  body: string
  /** One of our own, and the same for every report. */
  script?: string
}): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escaped(policyOf(script))}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escaped(title)}</title><style>${FONTS}html{-webkit-text-size-adjust:100%}body{margin:0;font-family:"Ktrader Sans",system-ui,sans-serif;font-variant-numeric:tabular-nums;font-kerning:none}${css}</style></head><body>${body}${script === "" ? "" : `<script>${script}</script>`}</body></html>`
