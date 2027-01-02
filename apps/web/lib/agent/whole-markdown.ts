import remend, { isWithinCodeBlock } from "remend"

/** A header row means nothing until the row of dashes below it is there. */
function withoutHalfTable(text: string): string {
  const lines = text.split("\n")
  const before = lines.findLastIndex(
    (line) => !line.trimStart().startsWith("|")
  )
  const rows = lines.slice(before + 1)
  const isTable = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/.test(rows[1] ?? "")
  // The dashes are whole once there are as many as names.
  const cells = (row = "") => row.split("|").length
  return rows.length === 0 ||
    (isTable && (rows.length > 2 || cells(rows[0]) === cells(rows[1])))
    ? text
    : lines.slice(0, before + 1).join("\n")
}

/** Without what only the next letters give a meaning. */
function withoutHalfMark(text: string): string {
  // Marks at the very end open something that is not there yet, or close what `remend` closes.
  const ended = text.replace(/`+$/, "").replace(/\n$/, "")
  if (isWithinCodeBlock(ended, ended.length)) return ended
  return (
    withoutHalfTable(ended.replace(/[*_~`]+$/, ""))
      // The address of a link may still follow its words.
      .replace(/\[([^[\]\n]*)\]$/, "$1")
  )
}

/**
 * Markdown whose last piece can be unfinished, closed so that no mark is left over. An answer
 * that is over keeps everything that could be meant as it stands, such as "p <q".
 */
export const wholeMarkdown = (text: string, isRunning: boolean): string =>
  remend(isRunning ? withoutHalfMark(text) : text, {
    linkMode: "text-only",
    katex: false,
    htmlTags: isRunning,
    pendingInlineMarkers: isRunning,
  })
