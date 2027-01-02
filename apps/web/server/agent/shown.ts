/**
 * What is saved of the steps of an answer and sent to the page: the input and the output of each
 * call as JSON, and what the model thinks. Without secrets, and not too long.
 */
import { hideSecrets, hideSecretValue } from "../../lib/agent/hide-secrets"
import { withoutSecrets } from "../secrets"

/** As much as a model is given of one answer (`capabilities/invoke.ts`). */
const MOST_LETTERS = 40_000
const LONGEST_TEXT = 4_000
/**
 * The letters of all steps that one run of an answer keeps. The whole answer is saved again every
 * moment while it grows (`run.ts`), and a page that has nothing of it yet loads all of it.
 */
const MOST_KEPT = 200_000
/** A step gets this much however long the answer is. */
const LEAST_LETTERS = 2_000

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
const shortened = (json: string, most: number, longest: number): string =>
  JSON.stringify(JSON.parse(json), (_name, one: unknown) => {
    if (Array.isArray(one)) return one.slice(0, most) as unknown[]
    return typeof one === "string" && one.length > longest
      ? `${one.slice(0, longest)}…`
      : one
  })

/** Secrets go first: one that is cut in half is no longer known as one. */
export function shownOf(value: unknown, letters = MOST_LETTERS): Shown {
  const json = clean(value)
  const longest = Math.min(LONGEST_TEXT, Math.floor(letters / 4))
  if (json.length <= letters) return { json, isCut: false }
  for (const most of [200, 100, 50, 20, 10, 5, 2, 1]) {
    const short = shortened(json, most, longest)
    if (short.length <= letters) return { json: short, isCut: true }
  }
  // Not a list but thousands of names. It is then shown as text.
  return { json: JSON.stringify(json.slice(0, letters / 2)), isCut: true }
}

/** How much room the steps of one run still have. */
export function openRoom(most = MOST_KEPT) {
  let left = most
  return {
    /** For the next input or output. Each takes a part of what is left, so the last ones get some too. */
    get letters(): number {
      return Math.floor(
        Math.min(MOST_LETTERS, Math.max(LEAST_LETTERS, left / 4))
      )
    },
    get isFull(): boolean {
      return left <= 0
    },
    take: (json: string): void => void (left -= json.length),
  }
}

/** Where a private key begins that has not ended yet, or -1. */
const openKey = (text: string): number => {
  const at = text.lastIndexOf("-----BEGIN ")
  return at !== -1 && !/-----END [^\n]*-----/.test(text.slice(at)) ? at : -1
}

/**
 * Passes on what the model thinks in whole lines. A thought comes in pieces of a few letters, and a
 * secret that is spread over two of them is not known as one.
 */
export function openThoughts(send: (text: string) => void) {
  let held = ""
  const pass = (text: string): void => {
    held = held.slice(text.length)
    if (text !== "") send(withoutSecrets(hideSecrets(text)))
  }
  return {
    add(piece: string): void {
      held += piece
      const key = openKey(held)
      const lines = key === -1 ? held : held.slice(0, key)
      pass(lines.slice(0, lines.lastIndexOf("\n") + 1))
    },
    /** The thought is over, as something else follows. */
    end: (): void => pass(held),
  }
}
