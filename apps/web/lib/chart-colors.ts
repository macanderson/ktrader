/**
 * The theme's colours for a canvas. CSS keeps them in OKLCH, which the chart
 * library cannot read, so the browser paints each one on a pixel and reads it
 * back as plain red, green, blue and opacity.
 */
export function readColors<Name extends string>(
  element: HTMLElement,
  names: Record<Name, string>
): Record<Name, string> {
  const style = getComputedStyle(element)
  const canvas = document.createElement("canvas")
  canvas.width = canvas.height = 1
  const context = canvas.getContext("2d", { willReadFrequently: true })
  const read = (variable: string): string => {
    if (!context) return "rgba(128, 128, 128, 1)"
    context.clearRect(0, 0, 1, 1)
    context.fillStyle = style.getPropertyValue(variable)
    context.fillRect(0, 0, 1, 1)
    const [red, green, blue, alpha = 255] = context.getImageData(
      0,
      0,
      1,
      1
    ).data
    return `rgba(${red}, ${green}, ${blue}, ${(alpha / 255).toFixed(3)})`
  }
  return Object.fromEntries(
    Object.entries<string>(names).map(([name, variable]) => [
      name,
      read(variable),
    ])
  ) as Record<Name, string>
}
