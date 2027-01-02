/// <reference types="node" />
import { readFileSync } from "node:fs"
import { describe, expect, it } from "vitest"

import { contrast, readTheme, stack } from "@ktrader/ui/lib/contrast"

const css = readFileSync(
  new URL("../styles/globals.css", import.meta.url),
  "utf8"
)

/** [text, what it sits on from the bottom up]. Small text, so 4.5:1. */
const TEXT: [string, string[]][] = [
  ...["background", "card", "popover", "muted"].flatMap(
    (surface): [string, string[]][] => [
      ["foreground", [surface]],
      ["soft", [surface]],
      ["muted-foreground", [surface]],
      ["up", [surface]],
      ["down", [surface]],
      ["warn", [surface]],
    ]
  ),
  ["foreground", ["raised"]],
  ["soft", ["raised"]],
  ["muted-foreground", ["raised"]],
  ["primary-foreground", ["primary"]],
  ["primary-foreground", ["background", "primary/80"]],
  ["up-ink", ["up-solid"]],
  ["up-ink-soft", ["up-solid"]],
  ["down-ink", ["down-solid"]],
  ["down-ink-soft", ["down-solid"]],
  // The words of the call card may lie on the cropped k.
  ["up-ink", ["up-art"]],
  ["up-ink-soft", ["up-art"]],
  ["down-ink", ["down-art"]],
  ["down-ink-soft", ["down-art"]],
  ["wait-ink", ["wait-solid"]],
  ["wait-ink-soft", ["wait-solid"]],
  // The dark tile inside a coloured call card swaps ink and fill.
  ["up-solid", ["up-ink"]],
  ["down-solid", ["down-ink"]],
  // Tinted chips and rows, on the page and inside a card.
  ...["background", "card"].flatMap((surface): [string, string[]][] => [
    ["up", [surface, "up-wash"]],
    ["down", [surface, "down-wash"]],
    ["warn", [surface, "warn-wash"]],
    ["foreground", [surface, "up-wash"]],
    ["foreground", [surface, "down-wash"]],
    ["foreground", [surface, "warn-wash"]],
    ["soft", [surface, "warn-wash"]],
    // The primitives' own tints: outline buttons and inputs, hover and badges.
    ["foreground", [surface, "input/30"]],
    ["muted-foreground", [surface, "muted/50"]],
    ["destructive", [surface, "destructive/10"]],
  ]),
]

/**
 * Marks, borders of controls and the focus ring: 3:1. The fills `up-solid` and
 * `down-solid` are not here. They always carry words, and those are checked
 * above. What stands alone uses `up-mark` and `down-mark`.
 */
const MARKS: [string, string[]][] = ["background", "card"].flatMap(
  (surface): [string, string[]][] => [
    ["ring", [surface]],
    ["input", [surface]],
    ["faint", [surface]],
    ["up-mark", [surface]],
    ["down-mark", [surface]],
    ["model-mark", [surface]],
    ["market", [surface]],
    ["size-mid", [surface]],
    ["size-whale", [surface]],
    ["size-mega", [surface]],
    ["line-1", [surface]],
    ["line-2", [surface]],
    ["line-3", [surface]],
    ["line-4", [surface]],
  ]
)

describe.each(["light", "dark"] as const)("%s theme", (mode) => {
  const theme = readTheme(css, mode)
  const ratio = (top: string, under: string[]) =>
    contrast(stack(theme, [...under, top]), stack(theme, under))

  it.each(TEXT)("%s on %j is readable", (text, under) => {
    expect(ratio(text, under)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(MARKS)("%s on %j can be told apart", (mark, under) => {
    expect(ratio(mark, under)).toBeGreaterThanOrEqual(3)
  })

  it("makes bigger orders stronger, never weaker", () => {
    const steps = ["retail", "mid", "whale", "mega"].map((size) =>
      ratio(`size-${size}`, ["background"])
    )
    expect(steps).toEqual([...steps].sort((a, b) => a - b))
  })
})

it("keeps paper white with the colours of the light theme, whatever the page has", () => {
  // `readTheme` reads the light colours from the block that paper shares with the page.
  expect(stack(readTheme(css, "light"), ["card"])).toEqual([255, 255, 255])
  expect(css).toContain(
    "@custom-variant dark (&:is(.dark *):not(:where(.paper, .paper *)));"
  )
})

describe("the ruler itself", () => {
  it("agrees with the published extremes", () => {
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5)
    expect(contrast([119, 119, 119], [255, 255, 255])).toBeCloseTo(4.48, 2)
  })

  it("mixes translucent layers over what is below them", () => {
    const theme = {
      black: { rgb: [0, 0, 0], alpha: 1 },
      white: { rgb: [255, 255, 255], alpha: 0.5 },
    } as const
    expect(stack(theme, ["black", "white"])).toEqual([128, 128, 128])
    expect(stack(theme, ["black", "white/10"])).toEqual([26, 26, 26])
  })

  it("reads the dark theme as light plus overrides", () => {
    const light = readTheme(css, "light")
    const dark = readTheme(css, "dark")
    expect(Object.keys(dark).sort()).toEqual(Object.keys(light).sort())
    expect(dark["warn-solid"]).toEqual(light["warn-solid"])
    expect(dark.background).not.toEqual(light.background)
  })
})
