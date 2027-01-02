/**
 * Reads the theme out of globals.css and measures it. Only the tests use this:
 * the browser does its own colour maths.
 */
export type Rgb = readonly [red: number, green: number, blue: number]
export interface Paint {
  rgb: Rgb
  alpha: number
}
export type Theme = Record<string, Paint>

const clamp = (value: number) => Math.min(1, Math.max(0, value))

function toLinearRgb(l: number, c: number, h: number): number[] {
  const angle = (h * Math.PI) / 180
  const a = c * Math.cos(angle)
  const b = c * Math.sin(angle)
  const long = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const medium = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const short = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * long - 3.3077115913 * medium + 0.2309699292 * short,
    -1.2684380046 * long + 2.6097574011 * medium - 0.3413193965 * short,
    -0.0041960863 * long - 0.7034186147 * medium + 1.707614701 * short,
  ]
}

/** Drops chroma until the colour fits sRGB, as browsers do on ordinary screens. */
function oklchToRgb(l: number, c: number, h: number): Rgb {
  let chroma = c
  let linear = toLinearRgb(l, chroma, h)
  while (chroma > 0 && linear.some((v) => v < -0.0005 || v > 1.0005)) {
    chroma = Math.max(0, chroma - 0.002)
    linear = toLinearRgb(l, chroma, h)
  }
  const [red = 0, green = 0, blue = 0] = linear.map((value) => {
    const v = clamp(value)
    const gamma = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055
    return Math.round(gamma * 255)
  })
  return [red, green, blue]
}

const OKLCH =
  /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*(?:\/\s*([\d.]+)\s*)?\)$/

function parsePaint(value: string): Paint | null {
  const match = OKLCH.exec(value)
  if (!match) return null
  const [, l, c, h, alpha] = match
  return {
    rgb: oklchToRgb(Number(l), Number(c), Number(h)),
    alpha: alpha === undefined ? 1 : Number(alpha),
  }
}

function declarations(css: string, selector: string): Map<string, string> {
  const start = css.indexOf(`\n${selector} {`)
  if (start < 0) throw new Error(`${selector} is not in the stylesheet`)
  const block = css.slice(start, css.indexOf("\n}", start))
  return new Map(
    [...block.matchAll(/--([\w-]+):\s*([^;]+);/g)].map(
      ([, name = "", value = ""]) => [name, value.trim()]
    )
  )
}

/** Every colour of one theme by name, references followed. Dark starts from light, exactly as in CSS. */
export function readTheme(css: string, mode: "light" | "dark"): Theme {
  const names = declarations(css, ":root,\n.paper")
  if (mode === "dark")
    for (const [name, value] of declarations(css, ".dark"))
      names.set(name, value)
  const theme: Theme = {}
  for (const [name, declared] of names) {
    let value = declared
    for (let hops = 0; hops < 5; hops++) {
      const reference = /^var\(--([\w-]+)\)$/.exec(value)
      if (!reference) break
      value = names.get(reference[1] ?? "") ?? ""
    }
    const paint = parsePaint(value)
    if (paint) theme[name] = paint
  }
  return theme
}

/** What the eye gets when translucent layers sit on an opaque one. First name is the bottom. */
export function stack(theme: Theme, layers: readonly string[]): Rgb {
  let below: Rgb = [0, 0, 0]
  for (const layer of layers) {
    // "input/30" means that colour at 30% strength, as in Tailwind.
    const [name = "", strength] = layer.split("/")
    const paint = theme[name]
    if (!paint) throw new Error(`no colour called ${name}`)
    const alpha = strength ? Number(strength) / 100 : paint.alpha
    const mix = (i: 0 | 1 | 2) =>
      Math.round(paint.rgb[i] * alpha + below[i] * (1 - alpha))
    below = [mix(0), mix(1), mix(2)]
  }
  return below
}

const luminance = (rgb: Rgb) => {
  const [red, green, blue] = rgb.map((channel) => {
    const v = channel / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }) as [number, number, number]
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}
