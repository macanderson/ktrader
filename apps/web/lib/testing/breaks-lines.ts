const NO_CLOSE = /^(?:br|hr|img|input|link|meta|path|circle|line|rect)$/

/**
 * Whether words in static markup may run over several lines: what the nearest `whitespace-*`
 * class around them says. Unit tests have no layout, and a sentence that cannot break pushes
 * what stands beside it out of view.
 */
export function breaksLines(html: string, words: string): boolean {
  const at = html.indexOf(words)
  if (at < 0) throw new Error(`The page does not say "${words}".`)
  const around: string[] = []
  for (const [tag, end, name = ""] of html
    .slice(0, at)
    .matchAll(/<(\/?)([a-z][a-z0-9]*)[^>]*>/gi)) {
    if (end) around.pop()
    else if (!tag.endsWith("/>") && !NO_CLOSE.test(name)) around.push(tag)
  }
  for (const tag of around.reverse()) {
    const classes = /class="([^"]*)"/.exec(tag)?.[1]?.split(" ") ?? []
    if (classes.includes("whitespace-nowrap")) return false
    if (classes.includes("whitespace-normal")) return true
  }
  return true
}
