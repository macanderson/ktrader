import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { noCandidates, sampleCandidates } from "@/app/kit/candidate-samples"

import { CandidatesView } from "./candidates"

const words = (view: React.ReactElement): string =>
  renderToStaticMarkup(view)
    .replace(/<[^>]*>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")

it("says of each rule how its trial stands, with the numbers of the judge", () => {
  const view = <CandidatesView page={sampleCandidates} />
  const text = words(view)
  expect(text).toContain("9 rules, 1 earned a place, judged up to 2026-12-27")
  expect(text).toContain("Not judged yet. Place 5, written by a signed-in")
  // Rounded down: a rule is never said to be nearer than it is.
  expect(text).toContain("On trial, 36% of the way. Place 4")
  expect(text).toContain("6.32 Needs 164")
  expect(text).toContain("with 102 of the 98.4 it needed.")
  expect(text).toContain("Trial ended. Place 2")
  expect(text).toContain("had no number for what it made.")
  expect(text).toContain("cannot read the rule")
  // The two that still have time say until when.
  expect(text.split("if it has no place by then.")).toHaveLength(3)
  expect(text).toContain(
    "Solana, 15-minute up or down takes no round since 2026-12-27: its saved day did not come."
  )
  expect(renderToStaticMarkup(view)).toContain('href="/shepherd?rules=1"')
})

it("says why no trial is shown, and shows the rules all the same", () => {
  const [first] = sampleCandidates.candidates
  if (!first) throw new Error("The samples have no rule.")
  const problem = "The stored tests cannot be read."
  const text = words(
    <CandidatesView
      page={{
        ...sampleCandidates,
        judged: { ...sampleCandidates.judged, problem, earnedPlaces: null },
        candidates: [{ ...first, test: null }],
      }}
    />
  )
  expect(text).toContain(problem)
  expect(text).toContain(`${first.claim} Not known.`)
  expect(text).not.toContain("earned a place,")
})

it("says how a first rule comes to be, and calls no damaged list empty", () => {
  expect(words(<CandidatesView page={noCandidates} />)).toContain(
    "No rule on trial yet"
  )
  const older = words(<CandidatesView page={noCandidates} isOlder />)
  expect(older).toContain("No older rules")
  expect(older).toContain("Newest rules")
  const damaged = { ...noCandidates, problem: "The list is damaged." }
  const text = words(<CandidatesView page={damaged} />)
  expect(text).toContain("The list is damaged.")
  expect(text).not.toContain("No rule on trial yet")
})
