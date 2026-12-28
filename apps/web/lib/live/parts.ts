/**
 * The parts of the desk that the pages read with `useDesk`. Each one holds only
 * what its page shows, so that a change anywhere else leaves the page alone.
 */
import type {
  ContractView,
  Desk,
  FlowStats,
  HourView,
  MarketSpec,
} from "@ktrader/core"
import { hourOfDay } from "@ktrader/ui/lib/format"

/** Which contracts the Markets page lists. */
export type GroupKind = "all" | "calls" | "updown" | "above" | "range"

/** Contracts that end together, under one heading. */
export interface Group {
  title: string
  /** Null when its contracts end at different times. */
  closeTs: number | null
  contracts: ContractView[]
}

/** Everything ktrader follows, grouped by when it ends. A group with nothing to show is left out. */
export function marketGroups(
  { current, next, hours }: Desk,
  kind: GroupKind
): Group[] {
  const wanted = ({ spec, score }: ContractView): boolean =>
    kind === "all" ||
    (kind === "calls" ? score.verdict.kind === "trade" : spec.kind === kind)
  return [
    {
      title: "15 minutes",
      closeTs: null,
      contracts: [current, next].filter((window) => window !== null),
    },
    ...hours.flatMap(({ closeTs, above, ranges }) => [
      { title: `${hourOfDay(closeTs)} levels`, closeTs, contracts: above },
      { title: `${hourOfDay(closeTs)} ranges`, closeTs, contracts: ranges },
    ]),
  ]
    .map((group) => ({ ...group, contracts: group.contracts.filter(wanted) }))
    .filter(({ contracts }) => contracts.length > 0)
}

/** When each listed hour ends, soonest first. */
export const hourCloses = ({ hours }: Desk): number[] =>
  hours.map(({ closeTs }) => closeTs)

/** The hour that ends at `closeTs`. When that one is gone or none was chosen, the one trading now. */
export const hourAt = (
  { hours }: Desk,
  closeTs: number | null
): HourView | null =>
  hours.find((hour) => hour.closeTs === closeTs) ?? hours[0] ?? null

/** Bitcoin now. It moves every second, so whoever reads it is drawn again every second. */
export const bitcoinPrice = ({ index }: Desk): number | null =>
  index?.value ?? null

/** The 15-minute contracts on the desk. One that ends with the hour can be part of a set of contradicting prices. */
export const windowSpecs = ({ current, next }: Desk): MarketSpec[] =>
  [current, next].flatMap((window) => (window ? [window.spec] : []))

/** The money in the window that is trading now. */
export interface FlowWindow {
  ticker: string
  openTs: number
  closeTs: number
  flow: { minute: FlowStats; five: FlowStats; all: FlowStats }
  /** Trades from before this moment are missing. Null when none are. */
  flowFrom: number | null
}

/** Null while no window is trading or its trades are not known. */
export function flowWindow({ current }: Desk): FlowWindow | null {
  if (!current?.flow) return null
  const { spec, flow, flowFrom } = current
  const { ticker, openTs, closeTs } = spec
  return { ticker, openTs, closeTs, flow, flowFrom }
}
