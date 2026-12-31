import { CheckIcon, CircleDashedIcon, XIcon } from "lucide-react"

import { Explain } from "@ktrader/ui/kit/explain"
import { cn } from "@ktrader/ui/lib/utils"

/**
 * - `holds`: the result stands up to this question.
 * - `fails`: it does not.
 * - `open`: this question cannot say, or says a little of both.
 */
export type CheckAnswer = "holds" | "fails" | "open"

/** One question asked of a result, with its answer. */
export interface CheckLine {
  /** Which question this is. */
  id: string
  /** The question in a few words. */
  name: string
  answer: CheckAnswer
  /** The answer in one sentence. */
  title: string
  /** How it was asked and what came out. It stands behind an icon. */
  detail: string
}

/** The word and the mark say the answer, so colour is never the only sign. */
const MARKS = {
  holds: { Icon: CheckIcon, word: "Holds", tone: "text-up" },
  fails: { Icon: XIcon, word: "Fails", tone: "text-down" },
  open: { Icon: CircleDashedIcon, word: "Open", tone: "text-muted-foreground" },
} as const

/** Questions asked of a result, each with its answer in words. */
export function CheckList({
  lines,
  className,
}: {
  lines: readonly CheckLine[]
  className?: string
}) {
  return (
    <ul className={cn("grid gap-5", className)}>
      {lines.map(({ id, name, answer, title, detail }) => {
        const { Icon, word, tone } = MARKS[answer]
        return (
          <li key={id} className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
            <Icon
              aria-hidden="true"
              className={cn("mt-0.5 size-4 shrink-0", tone)}
            />
            <div className="grid min-w-0 gap-1">
              <p className="flex flex-wrap items-baseline gap-x-2 eyebrow text-muted-foreground">
                <span>{name}</span>
                <span className={tone}>{word}</span>
              </p>
              <div className="flex items-start gap-1">
                <p className="font-medium">{title}</p>
                <Explain about={`the question "${name}"`}>{detail}</Explain>
              </div>
            </div>
          </li>
        )
      })}
    </ul>
  )
}
