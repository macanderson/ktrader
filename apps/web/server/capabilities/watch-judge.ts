/**
 * `watch_judge`: whoever has read the research tables says whether an alarm of the watch was
 * false (`packages/live/src/sign-tests.ts`). A verdict is given once: two that are false
 * silence a sign for good. It reaches no bot.
 */
import type { InputOf } from "@ktrader/capabilities/registry"
import {
  type MarketVerdict,
  readWatchRecords,
  verdictProblem,
  writeVerdict,
} from "@ktrader/live/sign-tests"
import { gapSignWords } from "@ktrader/live/watch-state"

import { detail, plan } from "./change-words"
import { type Changes, no, yes } from "./handler"

const DAY = 86_400_000
const SIGN_WORDS: Readonly<Record<MarketVerdict["sign"], string>> = {
  gap: "The gap to the price",
  fall: "The fall of the gap",
}

const verdictOf = (
  { sign, series, day, verdict, why }: InputOf<"watch_judge">,
  now: number
): MarketVerdict => ({
  sign,
  dataset: series,
  place: Date.parse(day) / DAY,
  verdict,
  why,
  ts: now,
})

export const watchChanges: Pick<Changes, "watch_judge"> = {
  watch_judge: {
    async prepare(input, { tools }) {
      const now = tools.now()
      const problem = verdictProblem(
        await readWatchRecords(tools.store),
        verdictOf(input, now),
        now
      )
      return problem === null
        ? plan(
            "Judge an alarm of the watch. It can never be changed. Two false alarms in its first twelve months silence a sign.",
            detail("Sign", SIGN_WORDS[input.sign]),
            detail("Contracts", gapSignWords(input.series)),
            detail("Rang on", input.day),
            detail(
              "Verdict",
              input.verdict === "false" ? "False alarm" : "Right alarm"
            ),
            detail("Why", input.why)
          )
        : no(409, "no_verdict", problem)
    },
    async run(input, { tools }) {
      const problem = await writeVerdict(
        tools.store,
        verdictOf(input, tools.now())
      )
      return problem === null
        ? yes("Wrote the verdict down.")
        : no(409, "no_verdict", problem)
    },
  },
}
