import { planFor } from "@ktrader/core"
import { planKey } from "@ktrader/core/plan-key"
import type { BotMove, BotRelease } from "@ktrader/core/release"
import { MOVE_ASK_MS, RELEASE_SILENT_MS } from "@ktrader/core/release"
import { LEARNED_ODDS } from "@ktrader/core/rules/learned-odds"
import { describe, expect, it } from "vitest"

import {
  lookProblem,
  moveTo,
  pickWords,
  releaseNews,
  strategiesToPick,
  versionWords,
} from "./release"

const NOW = Date.UTC(2026, 11, 29, 19, 22)
const MINUTE = 60_000
const CURRENT = { commit: "b".repeat(40), ts: NOW - 300 * MINUTE }
const NEW = { commit: "c".repeat(40), ts: NOW - 30 * MINUTE }
const BEFORE = { commit: "a".repeat(40), ts: NOW - 600 * MINUTE }

const release = (changes: Partial<BotRelease> = {}): BotRelease => ({
  checkedTs: NOW,
  current: CURRENT,
  ready: { ...NEW, readyTs: NOW - 20 * MINUTE, changes: ["One"], count: 1 },
  previous: BEFORE,
  strategies: {
    [CURRENT.commit]: ["learned-odds@2"],
    [NEW.commit]: ["learned-odds@2", "learned-odds@4", "brand-new@1"],
  },
  move: null,
  problem: null,
  ...changes,
})

const move = (changes: Partial<BotMove> = {}): BotMove => ({
  id: "m1",
  commit: NEW.commit,
  strategies: { paper: null, real: null },
  askedTs: NOW,
  state: "asked",
  ts: NOW,
  problem: null,
  ...changes,
})

const said = (one: BotRelease | null, now = NOW) => {
  const news = releaseNews(one, now)
  return news && `${news.title}. ${news.lines.join(" ")}`
}

describe("the notice about a new version", () => {
  it("is not there without a server that says so, or without anything new", () => {
    expect(releaseNews(null, NOW)).toBeNull()
    expect(releaseNews(release({ ready: null }), NOW)).toBeNull()
  })

  it("says what is ready, and that both bots trade on", () => {
    expect(said(release())).toBe(
      "A new version is ready. It has 1 change since the version that trades. Both bots trade on with the old one until you move them."
    )
    expect(releaseNews(release(), NOW)?.button).toBe("See what is new")
  })

  it("follows a move, and offers no second one meanwhile", () => {
    const asked = releaseNews(release({ move: move() }), NOW)
    expect(asked).toMatchObject({
      title: "Moving to the new version",
      button: null,
    })
    expect(asked?.lines[0]).toContain("within a minute")
    expect(said(release({ move: move({ state: "moving" }) }))).toContain(
      "starts it next to the version that trades"
    )
    expect(said(release({ move: move({ commit: BEFORE.commit }) }))).toContain(
      "Going back to the version before"
    )
  })

  it("says that a move went well, for an hour", () => {
    const done = release({
      current: NEW,
      ready: null,
      move: move({ state: "done" }),
    })
    expect(said(done)).toContain("Moved to version ccccccc.")
    expect(releaseNews(done, NOW)?.isProblem).toBe(false)
    expect(releaseNews(done, NOW + 61 * MINUTE)).toBeNull()
    const halfDone = {
      ...done,
      move: move({ state: "done", problem: "It could not be assigned." }),
    }
    expect(said(halfDone)).toContain("It could not be assigned.")
    expect(releaseNews(halfDone, NOW)?.isProblem).toBe(true)
    // Yet another version does not hide what is left to do.
    const { ready } = release()
    expect(releaseNews({ ...halfDone, ready }, NOW)).toMatchObject({
      isProblem: true,
      button: "See what is new",
    })
    expect(said({ ...done, ready })).toContain("A new version is ready")
  })

  it("says why a move failed, and lets the owner try again", () => {
    const failed = release({
      move: move({ state: "failed", problem: "It did not come up." }),
    })
    expect(said(failed)).toBe("The bot was not moved. It did not come up.")
    expect(releaseNews(failed, NOW)).toMatchObject({
      isProblem: true,
      button: "Try again",
    })
    // A move back that failed is not tried again with the button for the new version.
    const back = release({
      move: move({ commit: BEFORE.commit, state: "failed", problem: "No." }),
    })
    expect(releaseNews(back, NOW)?.button).toBe("See what is new")
    // Later it is only a new version again.
    expect(said(failed, NOW + 61 * MINUTE)).toContain("A new version is ready")
  })

  it("says that nobody answers when the server does not see the click", () => {
    const late = NOW + MOVE_ASK_MS + MINUTE
    expect(said(release({ move: move() }), late)).toContain(
      "The server has not answered. You asked for a move 10 minutes ago or more"
    )
  })
})

describe("what the window about a new version says", () => {
  it("offers the strategies that come with it, also one this page does not know", () => {
    const found = strategiesToPick(release())
    expect(found.map(({ id }) => id)).toEqual(["learned-odds@4", "brand-new@1"])
    expect(found[0]?.name).toContain("Learned odds 4")
    expect(found[1]?.name).toBe("brand-new@1")
    expect(strategiesToPick(release({ ready: null }))).toEqual([])
  })

  it("says what another strategy changes, and nothing when both keep theirs", () => {
    expect(pickWords(null, null)).toBeNull()
    expect(pickWords("learned-odds@4", null)).toContain("ends a paper run")
    expect(pickWords(null, "learned-odds@4")).toContain("real money")
  })

  it("names a version by its commit and its time", () => {
    expect(versionWords(NEW)).toMatch(/^ccccccc from Dec 29, /)
  })
})

describe("the server that looks for new versions", () => {
  it("is all right while it says so", () => {
    expect(lookProblem(release(), NOW + RELEASE_SILENT_MS)).toBeNull()
  })

  it("is named when it is silent, or says what is in its way", () => {
    expect(lookProblem(release(), NOW + RELEASE_SILENT_MS + 1)).toContain(
      "has not looked for new versions since"
    )
    expect(lookProblem(release({ problem: "It cannot." }), NOW)).toBe(
      "It cannot."
    )
  })
})

describe("the press that moves both bots", () => {
  const { commit } = NEW
  const PLAN = planFor(LEARNED_ODDS)
  const pressed = (
    strategies: BotMove["strategies"],
    plans?: Parameters<typeof moveTo>[2]
  ) => moveTo(commit, strategies, plans).onPlan

  it("names the plan of each bot that gets a new strategy, and of no other", () => {
    const plans = { paper: null, real: PLAN }
    const both = { paper: "new@1", real: "new@1" }
    expect(moveTo(commit, both, plans)).toEqual({
      ...{ kind: "move", commit, strategies: both },
      onPlan: { paper: "none", real: planKey(PLAN) },
    })
    expect(pressed({ paper: null, real: "new@1" }, plans)).toEqual({
      real: planKey(PLAN),
    })
    expect(pressed({ paper: null, real: null }, plans)).toBeUndefined()
  })

  it("names no plan that a bot could have when nobody could tell which one it has", () => {
    const strategies = { paper: null, real: "new@1" }
    for (const plans of [undefined, { paper: PLAN }])
      expect(pressed(strategies, plans)).toEqual({ real: "not-told" })
  })
})

describe("a version with the private package", () => {
  const withIt = release({
    ready: {
      ...CURRENT,
      package: "0.2.0",
      readyTs: NOW,
      changes: [],
      count: 0,
    },
  })

  it("is told apart from the one of the same commit without it", () => {
    expect(said(withIt)).toBe(
      "A new version is ready. It has version 0.2.0 of the private package. Both bots trade on with the old one until you move them."
    )
    expect(versionWords({ ...CURRENT, package: "0.2.0" })).toMatch(
      /^bbbbbbb from .*, package 0\.2\.0$/
    )
  })

  it("is named by the press that moves to it", () => {
    const keep = { paper: null, real: null }
    expect(moveTo(NEW.commit, keep)).not.toHaveProperty("package")
    expect(
      moveTo(CURRENT.commit, keep, {}, { package: "0.2.0" })
    ).toMatchObject({ commit: CURRENT.commit, package: "0.2.0" })
  })

  it("does not call a failed move to another package of the commit the same", () => {
    const failed = move({
      commit: CURRENT.commit,
      package: "0.1.0",
      state: "failed",
    })
    const button = (package_: string) =>
      releaseNews({ ...withIt, move: { ...failed, package: package_ } }, NOW)
        ?.button
    expect(button("0.2.0")).toBe("Try again")
    expect(button("0.1.0")).toBe("See what is new")
  })
})
