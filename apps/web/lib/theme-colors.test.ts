import { readTheme, stack } from "@ktrader/ui/lib/contrast"
import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import { expect, it } from "vitest"

import { THEME_COLORS } from "./theme-colors"

const css = readFileSync(
  createRequire(import.meta.url).resolve("@ktrader/ui/globals.css"),
  "utf8"
)

it.each(["light", "dark"] as const)(
  "the browser's own bars have the colour of the %s page",
  (mode) => {
    const background = stack(readTheme(css, mode), ["background"])
    const hex = background.map((channel) =>
      channel.toString(16).padStart(2, "0")
    )
    expect(THEME_COLORS[mode]).toBe(`#${hex.join("")}`)
  }
)
