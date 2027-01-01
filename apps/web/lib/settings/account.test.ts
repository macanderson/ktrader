import { describe, expect, it } from "vitest"

import { createSettingsStore } from "../live/settings"

import { createAccountSettings, OTHER_ACCOUNT } from "./account"
import { fakeStorage } from "./testing"
import { DEFAULT_SETTINGS } from "./values"
import type { Settings } from "./values"

const MINUTE = 60_000

/** A browser and the account behind it. `answer` replaces what the server says. */
function start({
  kept = new Map<string, string>(),
  account = {} as Partial<Settings>,
  practice = false,
  who = "owner",
  session = who,
  here = () => who,
}: {
  kept?: Map<string, string>
  account?: Partial<Settings>
  practice?: boolean
  /** Whom the page was served for. */
  who?: string
  /** Whose session its requests carry. */
  session?: string
  /** Who is signed in when the browser is asked. */
  here?: () => string
} = {}) {
  const storage = fakeStorage(kept)
  const world = {
    now: 0,
    held: account,
    asked: [] as string[],
    answer: null as ((method: string) => Response | Promise<Response>) | null,
  }
  const send: typeof fetch = (_input, init) => {
    const method = init?.method ?? "GET"
    const body = typeof init?.body === "string" ? init.body : null
    world.asked.push(body ? `${method} ${body}` : method)
    if (world.answer) return Promise.resolve(method).then(world.answer)
    if (body) {
      const { account: whose, values } = JSON.parse(body) as {
        account?: string
        values: Partial<Settings>
      }
      if (whose !== session)
        return Promise.resolve(
          Response.json(
            { reason: "other_account", error: OTHER_ACCOUNT },
            { status: 409 }
          )
        )
      world.held = { ...world.held, ...values }
    }
    return Promise.resolve(
      Response.json({
        account: session,
        storage: "account",
        values: world.held,
        locked: [],
      })
    )
  }
  const settings = createSettingsStore(storage, null, here)
  const synced = createAccountSettings({
    settings,
    storage,
    send,
    practice,
    now: () => world.now,
  })
  return { kept, settings, synced, world }
}

const saved = (part: Partial<Settings>) =>
  new Map([
    [
      "ktrader.account.owner.settings",
      JSON.stringify({ ...DEFAULT_SETTINGS, ...part }),
    ],
  ])

const offline = () => {
  throw new TypeError("no network")
}

/** Lets everything that is under way finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((next) => setTimeout(next, 0))
}

describe("opening the app", () => {
  it("takes what the account holds, in a browser that never saw it", async () => {
    const { settings, synced, world } = start({
      account: { watchFalseAlarms: "every_two_years" },
    })
    await synced.refresh()
    expect(settings.get().watchFalseAlarms).toBe("every_two_years")
    expect(synced.get()).toEqual({ kind: "saved" })
    expect(world.asked).toEqual(["GET"])
  })

  it("carries a choice over that was made before there was an account", async () => {
    const { settings, synced, world } = start({
      kept: saved({ watchFalseAlarms: "twice_a_year", sound: true }),
    })
    await synced.refresh()
    expect(settings.get()).toMatchObject({
      watchFalseAlarms: "twice_a_year",
      sound: true,
    })
    // Neither the default nor what belongs to the device is sent.
    expect(world.held).toEqual({ watchFalseAlarms: "twice_a_year" })
  })

  it("does not ask again within a minute, unless told to", async () => {
    const { synced, world } = start()
    await synced.refresh()
    world.now += MINUTE - 1
    await synced.refresh()
    expect(world.asked).toHaveLength(1)
    await synced.retry()
    world.now += MINUTE
    await synced.refresh()
    expect(world.asked).toHaveLength(3)
  })

  it("drops a value that no longer makes sense", async () => {
    const { settings, synced, world } = start()
    world.answer = () =>
      Response.json({
        storage: "account",
        values: { watchFalseAlarms: -1, watchTellsDoubt: true },
        locked: [],
      })
    await synced.refresh()
    expect(settings.get()).toEqual({
      ...DEFAULT_SETTINGS,
      watchTellsDoubt: true,
    })
  })

  it("switches something off in every browser once it is off in one", async () => {
    const first = start({ account: { watchTellsDoubt: true } })
    await first.synced.refresh()
    first.synced.change({ watchTellsDoubt: false })
    await settle()
    expect(first.world.held).toEqual({ watchTellsDoubt: false })
    const second = start({
      account: first.world.held,
      kept: saved({ watchTellsDoubt: true }),
    })
    await second.synced.refresh()
    expect(second.settings.get().watchTellsDoubt).toBe(false)
    expect(second.world.asked).toEqual(["GET"])
  })

  it("puts what the plan leaves out back to its default, and sends none of it", async () => {
    const { settings, synced, world } = start({
      kept: saved({ watchFalseAlarms: "twice_a_year" }),
    })
    world.answer = () =>
      Response.json({
        storage: "account",
        values: {},
        locked: ["watchFalseAlarms"],
      })
    await synced.refresh()
    expect(settings.get().watchFalseAlarms).toBe(
      DEFAULT_SETTINGS.watchFalseAlarms
    )
    expect(world.asked).toEqual(["GET"])
  })
})

describe("a change", () => {
  it("counts here at once and reaches the account afterwards", async () => {
    const { settings, synced, world } = start()
    await synced.refresh()
    synced.change({ watchFalseAlarms: "monthly" })
    // In the same moment: a browser only asks about notifications during the click.
    expect(settings.get().watchFalseAlarms).toBe("monthly")
    expect(synced.get()).toEqual({ kind: "saving" })
    await settle()
    expect(world.held).toEqual({ watchFalseAlarms: "monthly" })
    expect(synced.get()).toEqual({ kind: "saved" })
  })

  it("sends nothing about this device", async () => {
    const { settings, synced, world } = start()
    synced.change({ sound: true })
    await settle()
    expect(settings.get().sound).toBe(true)
    expect(world.asked).toEqual([])
  })

  it("ends with the last of several in a row", async () => {
    const { synced, world } = start()
    await synced.refresh()
    for (const one of ["every_two_years", "twice_a_year", "monthly"] as const)
      synced.change({ watchFalseAlarms: one })
    await settle()
    expect(world.held).toEqual({ watchFalseAlarms: "monthly" })
    expect(synced.get()).toEqual({ kind: "saved" })
  })

  it("wins over the account when it was made before the account answered", async () => {
    const { settings, synced, world } = start({
      account: { watchFalseAlarms: "every_two_years", watchTellsDoubt: true },
    })
    const reading = synced.refresh()
    synced.change({ watchFalseAlarms: "monthly" })
    await reading
    await settle()
    expect(settings.get()).toMatchObject({
      watchFalseAlarms: "monthly",
      watchTellsDoubt: true,
    })
    expect(world.held).toEqual({
      watchFalseAlarms: "monthly",
      watchTellsDoubt: true,
    })
  })
})

describe("when something goes wrong", () => {
  it("keeps the change, says so, and sends it when asked again", async () => {
    const { settings, synced, world } = start()
    await synced.refresh()
    world.answer = offline
    synced.change({ watchFalseAlarms: "twice_a_year" })
    await settle()
    expect(synced.get()).toMatchObject({ kind: "failed", isWaiting: true })
    expect(settings.get().watchFalseAlarms).toBe("twice_a_year")
    world.answer = null
    await synced.retry()
    expect(world.held).toEqual({ watchFalseAlarms: "twice_a_year" })
    expect(synced.get()).toEqual({ kind: "saved" })
  })

  it("still knows after a reload what was not sent", async () => {
    const first = start({ account: { watchFalseAlarms: "every_two_years" } })
    first.world.answer = offline
    first.synced.change({ watchFalseAlarms: "twice_a_year" })
    await settle()
    const second = start({
      kept: first.kept,
      account: { watchFalseAlarms: "every_two_years" },
    })
    await second.synced.refresh()
    expect(second.settings.get().watchFalseAlarms).toBe("twice_a_year")
    expect(second.world.held).toEqual({ watchFalseAlarms: "twice_a_year" })
  })

  it("goes back to what the account holds when a change is refused for good", async () => {
    const { settings, synced, world } = start({
      account: { watchFalseAlarms: "every_two_years" },
    })
    await synced.refresh()
    world.answer = () =>
      Response.json(
        {
          reason: "not_allowed",
          error: "Your plan does not include False alarms.",
        },
        { status: 403 }
      )
    synced.change({ watchFalseAlarms: "twice_a_year" })
    await settle()
    expect(settings.get().watchFalseAlarms).toBe("every_two_years")
    expect(synced.get()).toEqual({
      kind: "failed",
      isWaiting: false,
      problem: "Your plan does not include False alarms.",
    })
  })

  it("passes on what the server says about its storage", async () => {
    const { synced, world } = start()
    world.answer = () =>
      Response.json(
        { reason: "unreachable", error: "The database did not answer." },
        { status: 503 }
      )
    await synced.refresh()
    expect(synced.get()).toEqual({
      kind: "failed",
      isWaiting: false,
      problem: "The database did not answer.",
    })
  })
})

describe("without an account to save to", () => {
  it("says that there is no database, and keeps the choice for later", async () => {
    const first = start()
    first.world.answer = () =>
      Response.json({ storage: "none", values: {}, locked: [] })
    await first.synced.refresh()
    expect(first.synced.get()).toEqual({
      kind: "browser_only",
      why: "no_database",
    })
    first.synced.change({ watchFalseAlarms: "monthly" })
    await settle()
    expect(first.world.asked).toEqual(["GET"])
    // A database is connected later.
    const second = start({ kept: first.kept })
    await second.synced.refresh()
    expect(second.world.held).toEqual({ watchFalseAlarms: "monthly" })
  })

  it("never asks a server in practice mode", async () => {
    const { settings, synced, world } = start({ practice: true })
    await synced.refresh()
    synced.change({ watchFalseAlarms: "monthly" })
    await synced.retry()
    expect(world.asked).toEqual([])
    expect(settings.get().watchFalseAlarms).toBe("monthly")
    expect(synced.get()).toEqual({ kind: "browser_only", why: "practice" })
  })

  it("forgets a change to a setting that is gone", async () => {
    const kept = new Map([
      ["ktrader.account.owner.settings", JSON.stringify({ bankroll: 5 })],
      ["ktrader.account.owner.unsaved", JSON.stringify(["bankroll", "risk"])],
    ])
    const { settings, synced, world } = start({ kept })
    await synced.refresh()
    await settle()
    expect(settings.get()).toEqual(DEFAULT_SETTINGS)
    expect(world.asked).toEqual(["GET"])
    expect(synced.get()).toEqual({ kind: "saved" })
  })

  it("sends a change once when the browser no longer takes anything new", async () => {
    // An earlier visit left a change behind. Since then the storage is full.
    const kept = saved({ watchTellsDoubt: true })
    kept.set(
      "ktrader.account.owner.unsaved",
      JSON.stringify(["watchTellsDoubt"])
    )
    const storage = {
      ...fakeStorage(kept),
      setItem: () => {
        throw new Error("full")
      },
    }
    const sent: string[] = []
    const synced = createAccountSettings({
      settings: createSettingsStore(storage, null, () => "owner"),
      storage,
      send: (_input, init) => {
        sent.push(init?.method ?? "GET")
        // Without this limit a mistake would go round for ever instead of failing.
        if (sent.length > 5) throw new Error("sent again and again")
        return Promise.resolve(
          Response.json({ storage: "account", values: {}, locked: [] })
        )
      },
      practice: false,
      now: () => 0,
    })
    await synced.refresh()
    expect(sent).toEqual(["GET", "POST"])
    expect(synced.get()).toEqual({ kind: "saved" })
  })

  it("works in a browser that keeps nothing", async () => {
    const world = { sent: 0 }
    const settings = createSettingsStore(null)
    const synced = createAccountSettings({
      settings,
      storage: null,
      send: () => {
        world.sent++
        return Promise.resolve(
          Response.json({ storage: "account", values: {}, locked: [] })
        )
      },
      practice: false,
      now: () => 0,
    })
    synced.change({ watchTellsDoubt: true })
    await settle()
    expect(world.sent).toBe(2)
    expect(synced.get()).toEqual({ kind: "saved" })
  })
})

describe("two people in one browser", () => {
  const A = "account-a"
  const B = "account-b"

  it("shows the second nothing of the first, and sends none of it", async () => {
    const kept = new Map<string, string>()
    const first = start({ kept, who: A })
    await first.synced.refresh()
    first.synced.change({ watchFalseAlarms: "monthly", sound: true })
    await settle()
    // This one never reached the first account.
    first.world.answer = offline
    first.synced.change({ watchTellsDoubt: true })
    await settle()
    expect([...kept.keys()].every((key) => key.includes(A))).toBe(true)

    const second = start({ kept, who: B })
    expect(second.settings.get()).toEqual(DEFAULT_SETTINGS)
    await second.synced.refresh()
    expect(second.settings.get()).toEqual(DEFAULT_SETTINGS)
    expect(second.world.asked).toEqual(["GET"])
    expect(second.world.held).toEqual({})
    expect([...kept.keys()].filter((key) => key.includes(A))).toEqual([])
  })

  it("does not put an unsaved change of the first over what the second has", async () => {
    const kept = new Map<string, string>()
    const first = start({ kept, who: A })
    first.world.answer = offline
    first.synced.change({ watchFalseAlarms: "twice_a_year" })
    await settle()
    const second = start({
      kept,
      who: B,
      account: { watchFalseAlarms: "every_two_years" },
    })
    await second.synced.refresh()
    expect(second.settings.get().watchFalseAlarms).toBe("every_two_years")
    expect(second.world.asked).toEqual(["GET"])
  })

  it("takes nothing over in a page of the first once the second has signed in", async () => {
    const { settings, synced, world } = start({
      who: A,
      session: B,
      account: { watchFalseAlarms: "every_two_years" },
    })
    await synced.refresh()
    expect(settings.get()).toEqual(DEFAULT_SETTINGS)
    expect(synced.get()).toEqual({
      kind: "failed",
      isWaiting: false,
      problem: OTHER_ACCOUNT,
    })
    synced.change({ watchFalseAlarms: "twice_a_year" })
    await settle()
    expect(world.asked).toEqual(["GET", "GET"])
    expect(world.held).toEqual({ watchFalseAlarms: "every_two_years" })
  })

  it("keeps nothing for the first from a tab that is still open", async () => {
    const kept = new Map<string, string>()
    let here = A
    const first = start({ kept, who: A, here: () => here })
    here = B
    start({ kept, who: B })
    first.world.answer = offline
    first.synced.change({ watchFalseAlarms: "monthly" })
    await settle()
    expect([...kept.keys()].filter((key) => key.includes(A))).toEqual([])
  })

  it("names its account with every change, so that the server can refuse it", async () => {
    const { synced, world } = start({ who: A })
    await synced.refresh()
    synced.change({ watchTellsDoubt: true })
    await settle()
    expect(world.asked[1]).toBe(
      `POST ${JSON.stringify({ account: A, values: { watchTellsDoubt: true } })}`
    )
  })
})
