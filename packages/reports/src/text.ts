/**
 * The text of a block: paragraphs, entries of a list and bold words, and nothing else. The
 * screen and the paper both read it from here, so they show the same.
 */
export interface Run {
  text: string
  strong: boolean
}
export interface Part {
  kind: "paragraph" | "entry"
  runs: Run[]
}

function runsOf(text: string): Run[] {
  // "**" that nothing closes stays as it is written.
  return text
    .split(/(\*\*[^*]+\*\*)/)
    .filter((piece) => piece !== "")
    .map((piece) =>
      /^\*\*[^*]+\*\*$/.test(piece)
        ? { text: piece.slice(2, -2), strong: true }
        : { text: piece, strong: false }
    )
}

export function partsOf(text: string): Part[] {
  const parts: { kind: Part["kind"]; text: string }[] = []
  for (const paragraph of text.split(/\n\s*\n/)) {
    let isOpen = false
    for (const line of paragraph.split("\n")) {
      const words = line.trim()
      if (words === "") continue
      const entry = /^[-*•]\s+(.*)$/.exec(words)
      const last = parts.at(-1)
      if (entry) parts.push({ kind: "entry", text: entry[1] ?? "" })
      else if (isOpen && last) last.text += ` ${words}`
      else parts.push({ kind: "paragraph", text: words })
      isOpen = true
    }
  }
  return parts.map(({ kind, text: words }) => ({ kind, runs: runsOf(words) }))
}
