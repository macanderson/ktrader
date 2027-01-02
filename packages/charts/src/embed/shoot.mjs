/**
 * Pictures of every sample chart: as it is used on a desktop and on a phone, in the light and
 * the dark, and on paper. To look at after a change:
 * `pnpm --filter @ktrader/charts shoot <folder> [sample]`.
 */
import { mkdirSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import process from "node:process"

import { build } from "esbuild"

import { bundle } from "./build.mjs"

const ROOT = join(import.meta.dirname, "../../../..")
const { chromium } = createRequire(join(ROOT, "apps/web/package.json"))(
  "@playwright/test"
)
const folder = process.argv[2]
const wanted = process.argv[3]
if (!folder) throw new Error("Say where the pictures go: pnpm shoot <folder>")
mkdirSync(folder, { recursive: true })

/** The samples and the HTML that a report would have, from the sources as they are now. */
const { outputFiles } = await build({
  stdin: {
    contents: `export { SAMPLES } from "../samples"; export { chartHtml } from "../html"; export { CHART_CSS } from "../style"`,
    resolveDir: import.meta.dirname,
  },
  bundle: true,
  format: "iife",
  globalName: "kit",
  write: false,
})
const script = await bundle()

const page_ = ({ html, css }, ink, isPrint) =>
  `<!doctype html><html lang="en" style="color-scheme:${ink}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>body{margin:12px;font-family:"Mona Sans",Inter,system-ui,sans-serif;background:${ink === "dark" ? "#05080b" : "#fff"}}${css}</style>${html}${isPrint ? "" : `<script>${script}</script>`}`

const browser = await chromium.launch()
/** What a report of the server would have, for each sample. */
const writer = await browser.newPage()
await writer.addScriptTag({ content: outputFiles[0].text })
const written = (ink, mode) =>
  writer.evaluate(
    ([ink, mode]) =>
      Object.entries(globalThis.kit.SAMPLES).map(([name, chart]) => ({
        name,
        html: globalThis.kit.chartHtml(chart, { ink, mode }),
        css: globalThis.kit.CHART_CSS,
      })),
    [ink, mode]
  )
const LOOKS = [
  { name: "desktop", width: 820, scale: 1.5, ink: "light" },
  { name: "desktop-dark", width: 820, scale: 1.5, ink: "dark" },
  { name: "phone", width: 390, scale: 2, ink: "light", phone: true },
  { name: "print", width: 704, scale: 1.5, ink: "light", print: true },
]
for (const look of LOOKS) {
  const context = await browser.newContext({
    viewport: { width: look.width, height: 700 },
    deviceScaleFactor: look.scale,
    hasTouch: look.phone === true,
    isMobile: look.phone === true,
  })
  const page = await context.newPage()
  page.on("pageerror", (error) => console.error(look.name, error.message))
  const mode = look.print ? "print" : "both"
  for (const { name, ...one } of await written(look.ink, mode)) {
    if (wanted && name !== wanted) continue
    // Two taps on the same place within a moment would be a double one.
    if (look.phone) await page.waitForTimeout(400)
    await page.setContent(page_(one, look.ink, look.print))
    const plot = page.locator(".kc-plot").first()
    // With something being read, as that is what a person sees.
    if (!look.print && (await plot.count()) > 0) {
      const box = await plot.boundingBox()
      const at = [box.x + box.width * 0.62, box.y + box.height * 0.45]
      if (look.phone) await page.touchscreen.tap(...at)
      else await page.mouse.move(...at)
    }
    await page
      .locator("figure.kc")
      .first()
      .screenshot({ path: join(folder, `${name}-${look.name}.png`) })
  }
  await context.close()
}
await browser.close()
