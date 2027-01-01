/**
 * The witness: a judge at a fixed commit, on a machine of its own, does the same work again and says its own
 * words. Where the two differ `bookOf` says "disputed", and that blocks nothing.
 *
 * It sees the ledger as it stood before the line, so both count the same tries. Its fakes are drawn with
 * another seed: they say whether a judge can be believed, and the word of a candidate does not depend on them.
 */
import type {
  ForwardLine,
  ReadingLine,
  WitnessLine,
} from "@ktrader/core/factory/book"
import { PROGRAM_JUDGE_FORM } from "@ktrader/core/factory/settings"

import { readFirst, readForward } from "./judge"
import type { JudgeSetup } from "./judge"

export async function witness(
  setup: JudgeSetup,
  of: number,
  seed: number
): Promise<WitnessLine> {
  const at = setup.lines.findIndex(
    (line): line is ReadingLine | ForwardLine =>
      line.at === of && (line.kind === "reading" || line.kind === "forward")
  )
  const line = setup.lines[at]
  if (line?.kind !== "reading" && line?.kind !== "forward")
    throw new Error("No reading and no forward day has this moment.")
  // Its numbers go nowhere, so there is nothing to lock.
  const before: JudgeSetup = {
    ...setup,
    lines: setup.lines.slice(0, at),
    numbersKey: null,
    isReplay: true,
  }
  const said: WitnessLine = {
    at: setup.now,
    form: PROGRAM_JUDGE_FORM,
    judge: setup.judge,
    kind: "witness",
    of,
    words: [],
    earned: [],
  }
  if (line.kind === "forward")
    return {
      ...said,
      earned: (await readForward(before, line.day))?.earned ?? [],
    }
  const ids = line.results.map(({ id }) => id)
  const again = await readFirst(before, ids, line.days, seed)
  return {
    ...said,
    // One that it would have refused has no word here, and is then disputed.
    words: again.flatMap((one) =>
      one.kind === "reading"
        ? one.results.map(({ id, word }) => ({ id, word }))
        : []
    ),
  }
}
