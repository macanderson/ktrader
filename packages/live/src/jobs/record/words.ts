import { sentenceOf } from "../learn"

/** An error as one sentence that ends like one. */
export function whyOf(error: unknown): string {
  const text = sentenceOf(error).trim()
  return /[.!?]$/.test(text) ? text : `${text}.`
}
