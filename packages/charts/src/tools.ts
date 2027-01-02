/** The buttons of a chart. Their pictures are drawn here, as a report has no icon set. */
const ICONS = {
  out: '<path d="M5 10h10"/>',
  in: '<path d="M5 10h10M10 5v10"/>',
  reset: '<path d="M4 10a6 6 0 1 0 2-4.5L4 7M4 3.5V7h3.5"/>',
  full: '<path d="M3.5 7.5v-4h4M12.5 3.5h4v4M16.5 12.5v4h-4M7.5 16.5h-4v-4"/>',
} as const

const WORDS = {
  out: "Zoom out",
  in: "Zoom in",
  reset: "Show everything",
  full: "Full screen",
} as const

const button = (name: keyof typeof ICONS): string =>
  `<button type="button" data-tool="${name}" aria-label="${WORDS[name]}" title="${WORDS[name]}"><svg viewBox="0 0 20 20" aria-hidden="true">${ICONS[name]}</svg></button>`

const file = (name: "png" | "csv", words: string): string =>
  `<button type="button" data-tool="${name}" aria-label="${words}" title="${words}">${name.toUpperCase()}</button>`

export const toolsHtml = (isEmpty: boolean): string =>
  isEmpty
    ? ""
    : `<div class="kc-tools" role="group" aria-label="Chart">${button("out")}${button("in")}${button("reset")}${button("full")}${file("png", "Download as a PNG picture")}${file("csv", "Download the numbers as CSV")}</div>`
