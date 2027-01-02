/** What the page is sent of a tool's input and output: JSON without secrets, and not too long. */
import { hideSecretValue } from "../../lib/agent/hide-secrets"
import { withoutSecrets } from "../secrets"

/** As much as a model is given of one answer (`capabilities/invoke.ts`). */
const MOST_LETTERS = 40_000
const LONGEST_TEXT = 4_000

export interface Shown {
  json: string
  isCut: boolean
}

const clean = (value: unknown): string =>
  JSON.stringify(value, (name, one: unknown) => {
    const shown = hideSecretValue(name, one)
    return typeof shown === "string" ? withoutSecrets(shown) : shown
  }) ?? "null"

/** The first `most` of every list, and the beginning of every long text. */
const shortened = (json: string, most: number): string =>
  JSON.stringify(JSON.parse(json), (_name, one: unknown) => {
    if (Array.isArray(one)) return one.slice(0, most) as unknown[]
    return typeof one === "string" && one.length > LONGEST_TEXT
      ? `${one.slice(0, LONGEST_TEXT)}…`
      : one
  })

/** Secrets go first: one that is cut in half is no longer known as one. */
export function shownOf(value: unknown): Shown {
  const json = clean(value)
  if (json.length <= MOST_LETTERS) return { json, isCut: false }
  for (const most of [200, 100, 50, 20, 10, 5, 2, 1]) {
    const short = shortened(json, most)
    if (short.length <= MOST_LETTERS) return { json: short, isCut: true }
  }
  // Not a list but thousands of names. It is then shown as text.
  return { json: JSON.stringify(json.slice(0, MOST_LETTERS / 2)), isCut: true }
}
