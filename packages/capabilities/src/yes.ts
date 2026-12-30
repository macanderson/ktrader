/**
 * Whether the owner's own words are a yes, or a no, to a request that they have on the
 * screen. No model has a say in this: a model that could decide what counts as a yes could
 * approve its own request.
 *
 * It is strict on purpose. A message is a yes only when it starts with one and every other
 * word is polite, neutral or a word of the request itself. "Yes, but only 5 contracts",
 * "yes?" and "yes, clear the paper order" (to a request about real money) are not: they go to
 * the model like any message, and the request keeps waiting.
 */
import type { Approval } from "./approval"
import { CAPABILITIES } from "./registry"

const YES =
  /^(?:yes|yep|yeah|yup|ok|okay|sure|approve|approved|i approve|confirm|confirmed|i confirm|go ahead|go for it|do it|do that|proceed)(?= |$)/
const NO =
  /^(?:no|nope|nah|cancel|decline|declined|dont|do not|never mind|nevermind|forget it|reject|rejected)(?= |$)/

const NEUTRAL = new Set(
  "a ahead and approve approved bot confirm confirmed do for go i im it my now ok okay please proceed right sure thank thanks that the this to with yeah yep yes you".split(
    " "
  )
)
const NEUTRAL_NO = new Set(
  "no it that this please thanks thank you do dont cancel the i im want to not".split(
    " "
  )
)

/** Words that name one of the two bots, and are wrong for the other. */
const SIDE_WORDS: Readonly<Record<string, readonly string[]>> = {
  real: ["real", "live", "money"],
  paper: ["paper", "practice"],
}

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[\s.,!;:"“”()-]+/)
    .filter(Boolean)

export function readAnswer(
  message: string,
  { capability, input }: Pick<Approval, "capability" | "input">
): "yes" | "no" | null {
  // A question is no answer, and neither is a long text.
  if (message.includes("?") || message.length > 200) return null
  const words = wordsOf(message)
  const said = words.join(" ")
  const restAfter = (start: RegExpExecArray): string[] =>
    said.slice(start[0].length).split(" ").filter(Boolean)

  const no = NO.exec(said)
  if (no)
    return restAfter(no).every(
      (word) => NEUTRAL_NO.has(word) || ownWords(capability, input).has(word)
    )
      ? "no"
      : null

  const yes = YES.exec(said)
  if (!yes) return null
  const own = ownWords(capability, input)
  return restAfter(yes).every((word) => NEUTRAL.has(word) || own.has(word))
    ? "yes"
    : null
}

/** The words of the request: its title, how people say it, and which bot it is about. */
function ownWords(
  capability: Approval["capability"],
  input: Approval["input"]
): ReadonlySet<string> {
  const one = CAPABILITIES[capability]
  return new Set([
    ...wordsOf(one.title),
    ...("saidAs" in one ? (one.saidAs ?? []) : []),
    ...(typeof input.side === "string" ? (SIDE_WORDS[input.side] ?? []) : []),
  ])
}
