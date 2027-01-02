/** The K logomark of `docs/brand/logo/svg/ktrader-mark-on-light.svg`, and the colours of paper. */
export const MARK_WIDTH = 72
export const MARK_HEIGHT = 88

/** Corners in the box above. `isMint` is the part that has the brand's one colour. */
const SHAPES = [
  {
    isMint: false,
    spots: [
      [0, 0],
      [18, 0],
      [18, 88],
      [0, 88],
    ],
  },
  {
    isMint: true,
    spots: [
      [26, 54],
      [50.4, 23.5],
      [72, 23.5],
      [39.17, 64.54],
    ],
  },
  {
    isMint: false,
    spots: [
      [41.4, 71.4],
      [52, 58.1],
      [72, 88],
      [51.4, 88],
    ],
  },
] as const

/** The mark with its upper left corner at a place, as one path for each colour. */
export const logomark = (
  x: number,
  y: number,
  height: number
): { d: string; isMint: boolean }[] => {
  const scale = height / MARK_HEIGHT
  const at = (value: number) => Math.round(value * 100) / 100
  return SHAPES.map(({ spots, isMint }) => ({
    isMint,
    d: `${spots.map(([across, down], index) => `${index ? "L" : "M"}${at(x + across * scale)} ${at(y + down * scale)}`).join("")}Z`,
  }))
}

/** Paper is white and its words are dark. Mint is on the mark alone. */
export const PAPER = {
  ink: "#111111",
  soft: "#4d4d4d",
  rule: "#cfcfcf",
  strongRule: "#111111",
  mint: "#008f6e",
} as const
