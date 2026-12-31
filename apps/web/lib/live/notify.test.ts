import type { Alert } from "@ktrader/core"
import { market } from "@ktrader/core/flow/testing"
import { afterEach, describe, expect, it, vi } from "vitest"
import { alertLine } from "../alert-line"
import {
  browserBanner,
  createBuyAlert,
  createChime,
  createNotifier,
  isUrgent,
  notificationAccess,
  showBuy,
} from "./notify"
import type { BuyNews, Tune } from "./notify"
import { createSettingsStore } from "./settings"
import type { Settings } from "./settings"

afterEach(() => {
  vi.unstubAllGlobals()
})

const spec = market()
const edge = (side: "yes" | "no"): Alert => ({
  id: `edge ${side}`,
  ts: 1,
  kind: "edge",
  spec,
  model: 0.72,
  verdict: {
    kind: "trade",
    side,
    price: 6_100,
    maxPrice: 6_400,
    edge: 900,
    contracts: 31,
  },
})
const settled = (call: "yes" | null): Alert => ({
  id: "settled",
  ts: 2,
  kind: "settled",
  spec,
  result: "yes",
  call,
})
const opened: Alert = { id: "opened", ts: 3, kind: "opened", spec }

describe("which alerts interrupt", () => {
  it("a call, its result and a scheduled event do, the rest can wait", () => {
    expect(isUrgent(edge("yes"))).toBe(true)
    expect(isUrgent(settled("yes"))).toBe(true)
    expect(isUrgent(settled(null))).toBe(false)
    expect(isUrgent(opened)).toBe(false)
  })
})

function setup(chosen: Partial<Settings> = {}, isWatched = true) {
  const settings = createSettingsStore(null)
  settings.change(chosen)
  const happened: string[] = []
  const answer = { isAllowed: true }
  const page = { isWatched }
  const alert = createNotifier({
    settings,
    chime: {
      wake: () => Promise.resolve(void happened.push("wake")),
      play: (tune: Tune) => void happened.push(`play ${tune}`),
    },
    banner: {
      ask() {
        happened.push("ask")
        return Promise.resolve(answer.isAllowed)
      },
      show: ({ id }) => void happened.push(`show ${id}`),
    },
    isWatched: () => page.isWatched,
  })
  return { settings, alert, happened, answer, page }
}
const settle = () => new Promise((resolve) => setTimeout(resolve))

describe("respecting the settings", () => {
  it("stays silent and shows nothing unless asked to", () => {
    const { alert, happened } = setup({}, false)
    alert([edge("yes"), settled("yes")])
    expect(happened).toEqual([])
  })

  it("plays one tune for a batch, and only for what is urgent", () => {
    const { alert, happened } = setup({ sound: true })
    alert([opened])
    alert([])
    expect(happened).toEqual([])
    alert([opened, edge("no"), edge("yes")])
    alert([settled("yes")])
    expect(happened).toEqual(["play down", "play notice"])
  })

  it("shows every urgent one, but only to somebody who is looking elsewhere", () => {
    const { alert, happened, page } = setup({ notifications: true })
    alert([edge("yes")])
    expect(happened).toEqual([])
    page.isWatched = false
    alert([edge("yes"), opened, settled("yes")])
    expect(happened).toEqual(["show edge yes", "show settled"])
  })

  it("asks the browser in the moment the switch is turned on", async () => {
    const { settings, happened, answer } = setup()
    settings.change({ sound: true })
    // The question has to come while the click still counts, so not a moment later.
    expect(happened).toEqual(["wake"])
    await settle()
    expect(happened).toEqual(["wake", "play notice"])

    settings.change({ notifications: true })
    expect(happened.at(-1)).toBe("ask")
    await settle()
    expect(settings.get().notifications).toBe(true)

    settings.change({ notifications: false })
    answer.isAllowed = false
    settings.change({ notifications: true })
    await settle()
    expect(settings.get()).toMatchObject({ notifications: false, sound: true })
    expect(happened.filter((what) => what === "ask")).toHaveLength(2)
  })

  it("leaves the question to the tab in which the switch was turned on", async () => {
    const { settings, happened } = setup({}, false)
    settings.change({ sound: true, notifications: true })
    await settle()
    expect(happened).toEqual([])
    expect(settings.get().notifications).toBe(true)
  })
})

describe("telling of a buy of the bot", () => {
  const buy: BuyNews = {
    ticker: spec.ticker,
    leg: null,
    side: "no",
    title: "The bot called DOWN",
    detail: "Buy 100 at 37¢ or better.",
  }

  function buySetup(chosen: Partial<Settings>, isWatched: boolean) {
    const settings = createSettingsStore(null)
    settings.change(chosen)
    const happened: string[] = []
    const tellOf = createBuyAlert({
      settings,
      chime: {
        wake: () => Promise.resolve(),
        play: (tune) => void happened.push(`play ${tune}`),
      },
      tell: ({ title }) => void happened.push(title),
      isWatched: () => isWatched,
    })
    return { tellOf, happened }
  }

  it("goes by a switch of its own", () => {
    const { tellOf, happened } = buySetup(
      { sound: true, notifications: true },
      false
    )
    tellOf(buy)
    expect(happened).toEqual([])
  })

  it("plays the tune of the side, and shows it to somebody who looks elsewhere", () => {
    const here = buySetup({ botAlerts: true }, true)
    here.tellOf(buy)
    here.tellOf({ ...buy, side: "yes" })
    expect(here.happened).toEqual(["play down", "play up"])
    const away = buySetup({ botAlerts: true }, false)
    away.tellOf(buy)
    expect(away.happened).toEqual(["play down", buy.title])
  })

  it("keeps the sound when the browser says no to notifications", async () => {
    const { settings, happened, answer } = setup()
    answer.isAllowed = false
    settings.change({ botAlerts: true })
    expect(happened).toEqual(["wake", "ask"])
    await settle()
    expect(happened).toEqual(["wake", "ask", "play notice"])
    expect(settings.get().botAlerts).toBe(true)
  })
})

describe("createChime", () => {
  class FakeAudio {
    static made: FakeAudio[] = []
    state = "suspended"
    currentTime = 5
    destination = {}
    /** Pitch and start of every tone. */
    tones: number[][] = []
    constructor() {
      FakeAudio.made.push(this)
    }
    resume() {
      this.state = "running"
      return Promise.resolve()
    }
    createOscillator() {
      const frequency = { value: 0 }
      return {
        frequency,
        connect: (next: unknown) => next,
        start: (at: number) => this.tones.push([frequency.value, at]),
        stop: () => undefined,
      }
    }
    createGain() {
      const gain = {
        setValueAtTime: () => undefined,
        exponentialRampToValueAtTime: () => undefined,
      }
      return { gain, connect: (next: unknown) => next }
    }
  }

  it("makes no sound before it was woken, and does not catch up later", async () => {
    FakeAudio.made = []
    vi.stubGlobal("AudioContext", FakeAudio)
    const chime = createChime()
    chime.play("up")
    expect(FakeAudio.made).toHaveLength(0)
    await chime.wake()
    await chime.wake()
    expect(FakeAudio.made).toHaveLength(1)
    const [audio] = FakeAudio.made
    expect(audio?.tones).toEqual([])
    chime.play("up")
    const [first, second] = audio?.tones ?? []
    expect(audio?.tones).toHaveLength(2)
    expect(second?.[0]).toBeGreaterThan(Number(first?.[0]))
    expect(second?.[1]).toBeGreaterThan(Number(first?.[1]))
  })

  it("does without a sound device", async () => {
    vi.stubGlobal(
      "AudioContext",
      class {
        constructor() {
          throw new Error("no device")
        }
      }
    )
    const chime = createChime()
    await chime.wake()
    expect(() => chime.play("up")).not.toThrow()
  })
})

describe("browserBanner", () => {
  interface Shown {
    title: string
    options: NotificationOptions
    onclick?: (event: { preventDefault(): void }) => void
  }

  /** @param isPhone Phones have the constructor and refuse to use it. */
  function browser(answer: NotificationPermission, isPhone = false) {
    const shown: Shown[] = []
    vi.stubGlobal(
      "Notification",
      class {
        static permission: NotificationPermission = "default"
        static requestPermission() {
          this.permission = answer
          return Promise.resolve(answer)
        }
        constructor(title: string, options: NotificationOptions) {
          if (isPhone) throw new TypeError("Illegal constructor")
          shown.push(Object.assign(this, { title, options }))
        }
        close() {}
      }
    )
    const opened: string[] = []
    const focus = vi.fn()
    vi.stubGlobal("window", {
      open: (url: string) => void opened.push(url),
      focus,
    })
    const click = (which: number) =>
      shown[which]?.onclick?.({ preventDefault: () => undefined })
    return { shown, opened, focus, click }
  }

  it("asks, proves that it works, and then shows alerts that lead somewhere", async () => {
    const { shown, opened, focus, click } = browser("granted")
    browserBanner.show(edge("yes"))
    expect(shown).toEqual([])
    expect(notificationAccess()).toBe("default")
    expect(await browserBanner.ask()).toBe(true)
    expect(shown.map(({ title }) => title)).toEqual(["Notifications are on"])
    // Calls and the bot's buys have a switch each, and either one asks.
    expect(shown[0]?.options.body).toBe(
      "The alerts you turned on show up here while you look elsewhere."
    )

    browserBanner.show(edge("yes"))
    browserBanner.show(settled("yes"))
    expect(shown[1]).toMatchObject({
      title: alertLine(edge("yes")).title,
      options: { tag: spec.ticker, silent: true },
    })
    click(1)
    expect(opened).toEqual([expect.stringContaining(spec.ticker)])
    expect(opened[0]).toMatch(/^https:\/\/kalshi\.com\//)
    expect(focus).not.toHaveBeenCalled()
    // Its page is part of this site and open already.
    click(2)
    expect(opened).toHaveLength(1)
    expect(focus).toHaveBeenCalledOnce()
  })

  it("shows a buy of the bot, which opens the contract", async () => {
    const { shown, opened, click } = browser("granted")
    const buy: BuyNews = {
      ticker: spec.ticker,
      leg: null,
      side: "yes",
      title: "The bot called UP",
      detail: "Buy 100 at 55¢ or better.",
    }
    showBuy(buy)
    expect(shown).toEqual([])
    await browserBanner.ask()
    showBuy(buy)
    expect(shown[1]).toMatchObject({
      title: buy.title,
      options: { body: buy.detail, tag: `bot ${spec.ticker}` },
    })
    click(1)
    expect(opened).toEqual([expect.stringContaining(spec.ticker)])
  })

  it("lets a strategy's newer buy replace its older one, and no other strategy's", async () => {
    const { shown } = browser("granted")
    await browserBanner.ask()
    const buyOf = (leg: string): BuyNews => ({
      ticker: spec.ticker,
      leg,
      side: "yes",
      title: "The bot called UP",
      detail: "Buy 100 at 55¢ or better.",
    })
    for (const leg of ["btc", "btc2", "btc"]) showBuy(buyOf(leg))
    const [, first, neighbor, newer] = shown.map(({ options }) => options.tag)
    expect(newer).toBe(first)
    expect(neighbor).not.toBe(first)
  })

  it("takes no for an answer", async () => {
    const { shown } = browser("denied")
    expect(await browserBanner.ask()).toBe(false)
    browserBanner.show(edge("yes"))
    expect(shown).toEqual([])
  })

  it("goes through the service worker on a phone, and says no when there is none", async () => {
    browser("granted", true)
    vi.stubGlobal("navigator", {
      serviceWorker: { getRegistration: () => Promise.resolve(undefined) },
    })
    expect(await browserBanner.ask()).toBe(false)

    const showNotification = vi.fn(() => Promise.resolve())
    vi.stubGlobal("navigator", {
      serviceWorker: {
        getRegistration: () => Promise.resolve({ showNotification }),
      },
    })
    expect(await browserBanner.ask()).toBe(true)
    expect(showNotification).toHaveBeenCalledOnce()
    showNotification.mockRejectedValueOnce(new TypeError("not allowed"))
    expect(await browserBanner.ask()).toBe(false)
  })

  it("knows a browser without notifications", async () => {
    vi.stubGlobal("Notification", undefined)
    Reflect.deleteProperty(globalThis, "Notification")
    expect(notificationAccess()).toBe("unsupported")
    expect(await browserBanner.ask()).toBe(false)
  })
})
