import { describe, expect, it } from "vitest"

import {
  afterLook,
  afterMove,
  type BotRelease,
  isMoving,
  isReleaseNews,
  MOVE_ASK_MS,
  MOVE_MS,
  moveProblem,
  type LateSetting,
  newStrategies,
  RELEASE_NEWS_MS,
  type ReleaseFacts,
  settingsInUse,
  withMove,
} from "./release"

const NOW = Date.UTC(2026, 11, 29, 15)
const SECOND = 1_000
const MINUTE = 60 * SECOND
const OLD = { commit: "a".repeat(40), ts: NOW - 300 * MINUTE }
const NOW_ON = { commit: "b".repeat(40), ts: NOW - 200 * MINUTE }
const NEW = { commit: "c".repeat(40), ts: NOW - 20 * MINUTE }
const NEWER = { commit: "d".repeat(40), ts: NOW - 5 * MINUTE }
const KEEP = { paper: null, real: null }

const readyOf = (version: typeof NEW) => ({
  ...version,
  changes: ["A change", "Another one"],
  count: 2,
})

const facts = (changes: Partial<ReleaseFacts> = {}): ReleaseFacts => ({
  current: NOW_ON,
  ready: readyOf(NEW),
  previous: null,
  own: {
    commit: NEW.commit,
    strategies: ["one@1", "one@2"],
    settings: ["moveCash"],
  },
  problem: null,
  ...changes,
})

/** The server has the new version, and the one that trades has said what it knows. */
function saved(): BotRelease {
  const first = afterLook(
    null,
    facts({
      ready: null,
      previous: OLD,
      own: { commit: NOW_ON.commit, strategies: ["one@1"], settings: [] },
    }),
    NOW - 30 * MINUTE
  ).release
  return afterLook(first, facts(), NOW - 10 * MINUTE).release
}

/** The owner has asked for the new version. */
const asked = () =>
  withMove(saved(), { id: "m1", commit: NEW.commit, strategies: KEEP }, NOW)

describe("a look of the server", () => {
  it("names the versions, and since when a new one is ready", () => {
    const release = saved()
    expect(release).toMatchObject({
      current: NOW_ON,
      ready: { ...readyOf(NEW), readyTs: NOW - 10 * MINUTE },
      move: null,
    })
    const later = afterLook(release, facts(), NOW).release
    expect(later.ready?.readyTs).toBe(NOW - 10 * MINUTE)
    const newer = afterLook(release, facts({ ready: readyOf(NEWER) }), NOW)
    expect(newer.release.ready?.readyTs).toBe(NOW)
    expect(newer.step).toBeNull()
  })

  it("remembers what each version knows, and forgets versions that are gone", () => {
    const release = saved()
    expect(newStrategies(release, NEW.commit)).toEqual(["one@2"])
    expect(release.settings).toEqual({
      [NOW_ON.commit]: [],
      [NEW.commit]: ["moveCash"],
    })
    const gone = afterLook(
      release,
      facts({
        ready: readyOf(NEWER),
        own: { commit: NEWER.commit, strategies: ["one@1"], settings: [] },
      }),
      NOW
    ).release
    for (const said of [gone.strategies, gone.settings ?? {}])
      expect(Object.keys(said).sort()).toEqual([NOW_ON.commit, NEWER.commit])
  })

  it("offers no strategy as new while the one that trades has not said what it knows", () => {
    const release = afterLook(null, facts(), NOW).release
    expect(newStrategies(release, NEW.commit)).toEqual([])
  })

  it("is written down when something is new, and else every ten minutes", () => {
    const release = saved()
    const at = (now: number, changes?: Partial<ReleaseFacts>) =>
      isReleaseNews(release, afterLook(release, facts(changes), now).release)
    const last = release.checkedTs
    expect(isReleaseNews(null, release)).toBe(true)
    expect(at(last + MINUTE)).toBe(false)
    expect(at(last + RELEASE_NEWS_MS)).toBe(true)
    expect(at(last + MINUTE, { problem: "It cannot." })).toBe(true)
  })
})

describe("a move", () => {
  it("begins at the next look, and ends with the new version in use", () => {
    const { release, step } = afterLook(asked(), facts(), NOW + 30 * SECOND)
    expect(step).toMatchObject({ kind: "move", move: { id: "m1" } })
    expect(release.move?.state).toBe("moving")
    const done = afterMove(
      release,
      "m1",
      { ok: true, problem: null },
      NOW + 3 * MINUTE
    )
    expect(done).toMatchObject({
      current: NEW,
      ready: null,
      previous: NOW_ON,
      move: { state: "done", problem: null, ts: NOW + 3 * MINUTE },
    })
  })

  it("leaves everything as it was when the new version does not come up", () => {
    const { release } = afterLook(asked(), facts(), NOW)
    const failed = afterMove(
      release,
      "m1",
      { ok: false, problem: "It did not come up." },
      NOW + MINUTE
    )
    expect(failed).toMatchObject({
      current: NOW_ON,
      ready: readyOf(NEW),
      move: { state: "failed", problem: "It did not come up." },
    })
    // It has ended, so it cannot end once more.
    expect(afterMove(failed, "m1", { ok: true, problem: null }, NOW)).toBeNull()
    expect(
      afterMove(release, "m2", { ok: true, problem: null }, NOW)
    ).toBeNull()
  })

  it("goes back to the version before", () => {
    const release = { ...saved(), previous: OLD }
    const back = withMove(
      release,
      { id: "m1", commit: OLD.commit, strategies: KEEP },
      NOW
    )
    const begun = afterLook(back, facts({ previous: OLD }), NOW)
    expect(begun.step?.kind).toBe("move")
    expect(
      afterMove(begun.release, "m1", { ok: true, problem: null }, NOW)
    ).toMatchObject({ current: OLD, previous: null, ready: readyOf(NEW) })
  })

  it("is finished when the version trades already", () => {
    const begun = afterLook(asked(), facts(), NOW).release
    const { step } = afterLook(
      begun,
      facts({ current: NEW, ready: null, previous: NOW_ON }),
      NOW + 2 * MINUTE
    )
    expect(step).toMatchObject({ kind: "finish", move: { id: "m1" } })
  })

  it("does not begin when it was cut off, seen too late or overtaken", () => {
    const cut = afterLook(asked(), facts(), NOW).release
    const cases: [BotRelease, Partial<ReleaseFacts>, number, string][] = [
      [cut, {}, NOW + MINUTE, "cut off"],
      [asked(), {}, NOW + MOVE_ASK_MS + 1, "too late"],
      // Somebody moved the bot by hand meanwhile. The old click must not assign a strategy.
      [
        asked(),
        { current: NEW, ready: null, previous: NOW_ON },
        NOW + MOVE_ASK_MS + 1,
        "too late",
      ],
      [asked(), { ready: readyOf(NEWER) }, NOW, "Another version"],
    ]
    for (const [before, changes, now, why] of cases) {
      const { release, step } = afterLook(before, facts(changes), now)
      expect(step).toBeNull()
      expect(release.move?.state).toBe("failed")
      expect(release.move?.problem).toContain(why)
    }
  })

  it("is under way for a limited time only", () => {
    const { move } = asked()
    expect(isMoving(null, NOW)).toBe(false)
    expect(isMoving(move, NOW + MOVE_ASK_MS)).toBe(true)
    expect(isMoving(move, NOW + MOVE_ASK_MS + 1)).toBe(false)
    const begun = afterLook(asked(), facts(), NOW).release.move
    expect(isMoving(begun, NOW + MOVE_MS)).toBe(true)
    expect(isMoving(begun, NOW + MOVE_MS + 1)).toBe(false)
  })
})

describe("what the owner may ask for", () => {
  const problem = (
    release: BotRelease | null,
    commit = NEW.commit,
    paper: string | null = null,
    inUse: LateSetting[] = []
  ) =>
    moveProblem(
      release,
      { commit, strategies: { paper, real: null } },
      NOW,
      inUse
    )

  it("is the version that is ready, with a strategy it knows", () => {
    expect(problem(saved())).toBeNull()
    expect(problem(saved(), NEW.commit, "one@2")).toBeNull()
    expect(problem(saved(), NEW.commit, "two@1")).toContain("does not know")
  })

  it("is the version before too, without another strategy", () => {
    const release = { ...saved(), previous: OLD }
    expect(problem(release, OLD.commit)).toBeNull()
    expect(problem(release, OLD.commit, "one@1")).toContain("Go back first")
  })

  it("is the version before only once that one reads every setting that is in use", () => {
    const inUse = settingsInUse({ moveCash: false })
    expect(inUse).toEqual(["moveCash"])
    expect(settingsInUse({})).toEqual([])
    expect(settingsInUse(null)).toEqual([])
    const back = (settings?: Record<string, string[]>) =>
      problem(
        { ...saved(), previous: OLD, ...(settings && { settings }) },
        OLD.commit,
        null,
        inUse
      )
    // From before versions said it, or from before the setting.
    expect(back()).toContain("then go back")
    expect(back({ [OLD.commit]: [] })).toContain("then go back")
    expect(back({ [OLD.commit]: ["moveCash"] })).toBeNull()
    // A newer version reads it.
    expect(problem(saved(), NEW.commit, null, inUse)).toBeNull()
  })

  it("is nothing else", () => {
    expect(problem(null)).toContain("by hand")
    expect(problem(asked())).toContain("right now")
    expect(problem(saved(), NEWER.commit)).toContain("not ready")
    expect(problem(saved(), NOW_ON.commit)).toContain("not ready")
  })
})
