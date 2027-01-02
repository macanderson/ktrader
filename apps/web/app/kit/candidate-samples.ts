import type { CandidatesPage } from "@/server/capabilities/candidates-read"

type Candidate = CandidatesPage["candidates"][number]
type Test = NonNullable<Candidate["test"]>

const test: Test = {
  state: "running",
  countsFrom: "2026-12-20T00:00:00.000Z",
  lastRound: "2026-12-28T17:45:00.000Z",
  rounds: 412,
  roundsRefused: 0,
  wealth: 6.318,
  needs: 164.49,
  wayToItsPlace: 0.3612,
  earned: null,
  ended: null,
  daysLeftOut: 1,
  leftOutNow: [],
}
const candidate: Candidate = {
  place: 4,
  written: "2026-12-20T00:00:00.000Z",
  by: "an agent",
  claim: "The side that costs 70¢ or more wins more often than its price says.",
  strategy: null,
  rule: "Buys the side that costs 70¢ or more, one contract, in the last five minutes.",
  ruleHash: "sample",
  series: ["KXETH15M", "KXSOL15M"],
  lineCents: 0.5,
  dropsAt: "2027-12-20T00:00:00.000Z",
  test,
}

/** Made-up rules: one in each state that a trial can have. */
export const sampleCandidates: CandidatesPage = {
  listed: 9,
  older: 1,
  problem: null,
  judged: {
    lastDay: "2026-12-27",
    acceptedFalseShare: 0.1,
    found: 1,
    problem: null,
    earnedPlaces: [3],
  },
  replayedOn: { updown: ["KXETH15M", "KXSOL15M"], above: [], range: [] },
  countsLater: [],
  withoutASavedDay: [],
  candidates: [
    {
      ...candidate,
      place: 5,
      claim: "Prices settle down after the news of 8:30 AM.",
      by: "a signed-in person",
      test: {
        ...test,
        ...{ state: "not_met", lastRound: null, rounds: 0, wealth: 1 },
        ...{ needs: 210, wayToItsPlace: 0, daysLeftOut: 0 },
      },
    },
    candidate,
    {
      ...candidate,
      place: 3,
      claim: "Cheap contracts are bought too often in the first minute.",
      dropsAt: null,
      test: {
        ...test,
        ...{ state: "earned", wealth: 188.2, needs: 98.4 },
        wayToItsPlace: 1,
        earned: {
          at: "2026-12-26T03:15:00.000Z",
          ...{ wealth: 101.7, needed: 98.4, foundBefore: 0, isNewIdea: true },
        },
        leftOutNow: [
          {
            series: "KXSOL15M",
            since: "2026-12-27",
            why: "no_days",
            inWords: "its saved day did not come",
          },
        ],
      },
    },
    {
      ...candidate,
      place: 2,
      claim: "A price that jumps comes back within a minute.",
      rule: null,
      dropsAt: null,
      test: {
        ...test,
        ...{ state: "ended", needs: null, wayToItsPlace: null },
        ended: {
          at: "2026-12-24T11:00:00.000Z",
          why: "no_number",
          inWords: "A trade of a round had no number for what it made.",
        },
      },
    },
  ],
}

export const noCandidates: CandidatesPage = {
  ...sampleCandidates,
  ...{ listed: 0, older: null, candidates: [] },
  judged: {
    ...sampleCandidates.judged,
    lastDay: null,
    found: 0,
    earnedPlaces: [],
  },
}
