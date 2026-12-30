/** Sounds and browser notifications for the few alerts that are worth an interruption. */
import type { Alert, Side } from "@ktrader/core"
import { contractUrl } from "@ktrader/kalshi/links"
import { alertLine } from "../alert-line"
import type { AlertLine } from "../alert-line"
import { NOTIFICATION_BADGE, NOTIFICATION_ICON } from "../public-files"
import type { SettingsStore } from "./settings"

/** Rising for up and yes, falling for down and no. */
export type Tune = "up" | "down" | "notice"

export interface Chime {
  /** Browsers stay silent until the first click or key. Call this from one. */
  wake(): Promise<void>
  /** Does nothing while the browser does not allow sound. */
  play(tune: Tune): void
}

export interface Banner {
  /**
   * Asks the person for permission, which only works right after a click, and
   * shows a first notification. False when they said no or when nothing can be
   * shown here.
   */
  ask(): Promise<boolean>
  show(alert: Alert): void
}

/** One buy of the bot, in words. */
export interface BuyNews {
  ticker: string
  /** The strategy that bought, where the bot names one (`PlanLeg.id`). */
  leg: string | null
  side: Side
  title: string
  detail: string
}

/** Everything else can be read in the feed when there is time. */
export function isUrgent(alert: Alert): boolean {
  switch (alert.kind) {
    case "edge":
    case "event":
      return true
    case "news":
      return alert.item.impact === 3
    case "settled":
      return alert.call !== null
    case "big_order":
    case "edge_gone":
    case "opened":
      return false
  }
}

function tuneFor(alert: Alert): Tune {
  if (alert.kind === "edge") return alert.verdict.side === "yes" ? "up" : "down"
  return "notice"
}

export interface NotifierOptions {
  settings: SettingsStore
  chime: Chime
  banner: Banner
  /** Whether the page is in front of someone right now. */
  isWatched(): boolean
}

/** Returns what to call with every batch of new alerts. */
export function createNotifier({
  settings,
  chime,
  banner,
  isWatched,
}: NotifierOptions): (alerts: readonly Alert[]) => void {
  let before = settings.get()
  settings.subscribe(() => {
    const [old, now] = [before, settings.get()]
    before = now
    // Another tab made this change, and that one takes care of it.
    if (!isWatched()) return
    if (now.sound && !old.sound)
      void chime.wake().then(() => chime.play("notice"))
    if (now.notifications && !old.notifications)
      void banner.ask().then((isAllowed) => {
        if (!isAllowed) settings.change({ notifications: false })
      })
    if (now.botAlerts && !old.botAlerts) {
      void chime.wake().then(() => chime.play("notice"))
      // Without permission the sound is all there is, and that is worth keeping.
      void banner.ask()
    }
  })
  return (alerts) => {
    const { sound, notifications } = settings.get()
    const urgent = alerts.filter(isUrgent)
    const [first] = urgent
    if (first && sound) chime.play(tuneFor(first))
    if (notifications && !isWatched()) urgent.forEach(banner.show)
  }
}

/**
 * Returns what to call when the bot has bought. It has a switch of its own: the
 * others are about ktrader's calls, which the bot does not follow.
 */
export function createBuyAlert({
  settings,
  chime,
  tell,
  isWatched,
}: Omit<NotifierOptions, "banner"> & {
  tell: (buy: BuyNews) => void
}): (buy: BuyNews) => void {
  return (buy) => {
    if (!settings.get().botAlerts) return
    chime.play(buy.side === "yes" ? "up" : "down")
    if (!isWatched()) tell(buy)
  }
}

const TUNES: Record<Tune, number[]> = {
  up: [660, 880],
  down: [660, 440],
  notice: [660],
}

/** Two short, soft tones made on the spot, so there is no sound file to load. */
export function createChime(): Chime {
  let context: AudioContext | null = null
  return {
    async wake() {
      try {
        context ??= new AudioContext()
        if (context.state !== "running") await context.resume()
      } catch {
        // No sound device, or the browser still says no. Everything else goes on.
      }
    },
    play(tune) {
      // Tones for a sleeping context would all sound at once when it wakes.
      if (context?.state !== "running") return
      for (const [i, pitch] of TUNES[tune].entries()) {
        const start = context.currentTime + 0.02 + i * 0.14
        const tone = context.createOscillator()
        const volume = context.createGain()
        tone.frequency.value = pitch
        volume.gain.setValueAtTime(0.0001, start)
        volume.gain.exponentialRampToValueAtTime(0.2, start + 0.015)
        volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.22)
        tone.connect(volume).connect(context.destination)
        tone.start(start)
        tone.stop(start + 0.25)
      }
    },
  }
}

/** What the browser says about notifications from this site. */
export const notificationAccess = (): NotificationPermission | "unsupported" =>
  "Notification" in globalThis ? Notification.permission : "unsupported"

export const browserBanner: Banner = {
  async ask() {
    if (notificationAccess() === "unsupported") return false
    if ((await Notification.requestPermission()) !== "granted") return false
    return display("Notifications are on", {
      body: "Calls and scheduled events show up here while you look elsewhere.",
      tag: "welcome",
    })
  },
  show(alert) {
    if (notificationAccess() !== "granted") return
    const { title, detail, link } = alertLine(alert)
    // Of two with the same tag the browser shows only the newer one: two open tabs do not
    // say everything twice, and what is known about a contract does not pile up.
    const tag = "spec" in alert ? alert.spec.ticker : alert.id
    void display(title, { body: detail, tag }, addressOf(link))
  },
}

/** A notification about a buy of the bot. A click on it opens the contract. */
export function showBuy({ ticker, leg, title, detail }: BuyNews): void {
  if (notificationAccess() !== "granted") return
  // A strategy's newer buy replaces its older one, and never that of another strategy on the contract.
  const tag = leg === null ? `bot ${ticker}` : `bot ${leg} ${ticker}`
  const text = { body: detail, tag }
  void display(title, text, contractUrl({ ticker }))
}

/** Where a click on it leads. */
function addressOf(link: AlertLine["link"]): string {
  if (link.to === "contract") return contractUrl({ ticker: link.ticker })
  return link.to === "story" ? link.url : link.href
}

/** Returns whether it could be shown. */
async function display(
  title: string,
  text: { body: string; tag: string },
  url = "/"
): Promise<boolean> {
  const options = {
    ...text,
    // One that replaces another has to pop up again. TypeScript does not know this option yet.
    renotify: true,
    // The sound setting decides about noise, so these make none of their own.
    silent: true,
    icon: NOTIFICATION_ICON,
    // The small mark in the status bar of an Android phone.
    badge: NOTIFICATION_BADGE,
    data: { url },
  }
  try {
    const banner = new Notification(title, options)
    banner.onclick = (event) => {
      event.preventDefault()
      // Our own pages are open already, so this one only has to come to the front.
      if (url.startsWith("/")) window.focus()
      else window.open(url, "_blank", "noopener")
      banner.close()
    }
    return true
  } catch {
    // Phones refuse this and only take notifications through a service worker.
    return showThroughWorker(title, options).catch(() => false)
  }
}

async function showThroughWorker(
  title: string,
  options: NotificationOptions
): Promise<boolean> {
  const worker = await navigator.serviceWorker?.getRegistration()
  await worker?.showNotification(title, options)
  return worker !== undefined
}
