import { type Alert, opposite } from "@ktrader/core"
import {
  bitcoin,
  cents,
  compactDollars,
  odds,
  roughContracts,
  signedCents,
  timeOfDay,
  timeRange,
} from "@ktrader/ui/lib/format"
import {
  callWord,
  contractName,
  KIND_WORDS,
  payoutWords,
  sideWord,
  TIER_WORDS,
} from "@ktrader/ui/lib/words"
import type { Route } from "next"

/** What an alert says in the feed, and where it leads. */
export interface AlertLine {
  /** Picks the icon and its colour. */
  sort: "up" | "down" | "order" | "news" | "window" | "right" | "wrong"
  title: string
  detail: string
  link:
    | { to: "contract"; ticker: string; side: "yes" | "no" | null }
    | { to: "page"; href: Route }
    | { to: "story"; url: string }
}

export function alertLine(alert: Alert): AlertLine {
  switch (alert.kind) {
    case "edge": {
      const { spec, verdict, model } = alert
      const { side, edge, price } = verdict
      const name = spec.kind === "updown" ? "15 min" : contractName(spec)
      return {
        sort: side === "yes" ? "up" : "down",
        title: `${name}: ${callWord(spec.kind, side)} ${signedCents(edge)}`,
        detail: `Odds ${odds(side === "yes" ? model : 1 - model)}, price ${cents(price)}`,
        link: { to: "contract", ticker: spec.ticker, side },
      }
    }
    case "edge_gone":
      return {
        sort: "window",
        title: `Edge gone: ${contractName(alert.spec)}`,
        detail: "No longer worth buying",
        link: { to: "contract", ticker: alert.spec.ticker, side: null },
      }
    case "big_order": {
      const { spec, order } = alert
      const paid =
        order.taker === "yes" ? order.avgPrice : opposite(order.avgPrice)
      return {
        sort: "order",
        // The price is an average. A tenth of a cent is as fine as any order book gets.
        title: `${TIER_WORDS[order.tier]} bought ${sideWord(order.taker)}: ${roughContracts(order.qty)} at ${cents(Math.round(paid / 10) * 10)}`,
        detail: `${compactDollars(order.cost)} on ${contractName(spec)}`,
        link: { to: "contract", ticker: spec.ticker, side: null },
      }
    }
    case "opened":
      return {
        sort: "window",
        title: `Now trading: ${contractName(alert.spec)}`,
        detail:
          alert.spec.floorStrike === null
            ? KIND_WORDS[alert.spec.kind]
            : `Target ${bitcoin(alert.spec.floorStrike)}`,
        link: { to: "contract", ticker: alert.spec.ticker, side: null },
      }
    case "settled": {
      const { spec, result, call } = alert
      if (typeof result === "number")
        return {
          sort: "window",
          title: `Settled at ${payoutWords(result, callWord(spec.kind, "yes"))}${call === null ? "" : ", the call was neither right nor wrong"}`,
          detail: contractName(spec),
          link: { to: "page", href: "/journal" },
        }
      const verdict =
        call === null
          ? "no call was made"
          : call === result
            ? "the call was right"
            : "the call was wrong"
      return {
        sort: call === null ? "window" : call === result ? "right" : "wrong",
        title: `Ended ${callWord(spec.kind, result)}, ${verdict}`,
        detail: contractName(spec),
        link: { to: "page", href: "/journal" },
      }
    }
    case "event":
      return {
        sort: "news",
        title: `${alert.event.title} at ${timeOfDay(alert.event.ts)}`,
        detail: `No new calls ${timeRange(alert.event.quietFrom, alert.event.quietTo)}`,
        link: { to: "page", href: "/news" },
      }
    case "news":
      return {
        sort: "news",
        title: alert.item.title,
        detail: alert.item.source,
        link: { to: "story", url: alert.item.url },
      }
  }
}
