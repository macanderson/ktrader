/**
 * Holds the fills of a bot against the recorded hours (`../fills.ts`), and tells sums alone: no
 * order, no time and no market. It opens no sealed hour, and no reason makes it: an order that
 * needs one is counted and left for later.
 */
import type { SignalEntry } from "@ktrader/core"
import type { LookAverage } from "@ktrader/core/records/bot-look"
import { seriesOf } from "@ktrader/kalshi/coins"

import { checkFills, filledOrders, spanOf, sumFills } from "../fills"
import type { FilledOrder, FillSums, Judged } from "../fills"
import {
  dayOf,
  fileName,
  HOUR,
  hourOf,
  hourStart,
  sealedUntil,
} from "../format"
import { readHour, readManifest } from "../reader"
import type { FileStore } from "../stores"
import { isShut } from "./shut"

/** Why an order is held against nothing. */
type NotOpened = "shut" | "sealed" | "notRecorded"

interface Stretch {
  stream: string
  /** One right after the other, so that an order can wait across the top of an hour. */
  hours: string[]
  orders: FilledOrder[]
}

/** The hours whose lines tell of an order. */
function hoursFor(order: FilledOrder): string[] {
  const { fromTs, toTs } = spanOf(order)
  const hours: string[] = []
  for (let at = hourStart(hourOf(fromTs)); at <= toTs; at += HOUR)
    hours.push(hourOf(at))
  return hours
}

/** Orders whose hours touch, together: one way through the hours judges all of them. */
function stretchesOf(orders: readonly FilledOrder[]): Stretch[] {
  const stretches: Stretch[] = []
  const sorted = orders
    .map((order) => ({
      ...{ order, hours: hoursFor(order), stream: seriesOf(order.ticker) },
    }))
    .sort((a, b) =>
      a.stream === b.stream
        ? spanOf(a.order).fromTs - spanOf(b.order).fromTs
        : a.stream < b.stream
          ? -1
          : 1
    )
  for (const { order, hours, stream } of sorted) {
    const last = stretches.at(-1)
    const end = last?.hours.at(-1) ?? ""
    const isNext =
      last?.stream === stream &&
      hours.some((hour) => hourStart(hour) <= hourStart(end) + HOUR)
    if (last && isNext) {
      last.hours.push(...hours.filter((hour) => hour > end))
      last.orders.push(order)
    } else stretches.push({ stream, hours: [...hours], orders: [order] })
  }
  return stretches
}

export async function readFills(
  entries: readonly SignalEntry[],
  isPaper: boolean,
  store: FileStore,
  now: number
): Promise<object> {
  const orders = filledOrders(entries, isPaper)
  const left: Record<NotOpened, number> = { shut: 0, sealed: 0, notRecorded: 0 }

  const stored = new Map<string, Promise<ReadonlySet<string>>>()
  const namesOf = (day: string): Promise<ReadonlySet<string>> => {
    const known =
      stored.get(day) ??
      readManifest(store, day).then(
        (manifest) => new Set((manifest?.files ?? []).map(({ name }) => name))
      )
    stored.set(day, known)
    return known
  }
  const problemOf = async (order: FilledOrder): Promise<NotOpened | null> => {
    const stream = seriesOf(order.ticker)
    const hours = hoursFor(order)
    if (hours.some((hour) => isShut(stream, hour))) return "shut"
    if (hours.some((hour) => now < sealedUntil(hour))) return "sealed"
    for (const hour of hours)
      if (!(await namesOf(dayOf(hour))).has(fileName(stream, hour)))
        return "notRecorded"
    return null
  }

  const open: FilledOrder[] = []
  for (const order of orders) {
    const problem = await problemOf(order)
    if (problem === null) open.push(order)
    else left[problem]++
  }

  const judged: Judged[] = []
  for (const { stream, hours, orders: some } of stretchesOf(open)) {
    const check = checkFills(some, isPaper)
    let laterDoubts: Parameters<typeof check.end>[0] = []
    for (const name of hours) {
      const hour = await readHour(store, stream, name, { now })
      for await (const line of hour.lines()) check.apply(line)
      ;({ laterDoubts } = hour)
    }
    judged.push(...check.end(laterDoubts))
  }
  return {
    ordersThatFilled: orders.length,
    notOpened: {
      shutUntilTheJanuaryTest: left.shut,
      sealedForFourWeeks: left.sealed,
      notRecorded: left.notRecorded,
    },
    bought: plain(sumFills(judged.filter(({ order }) => !order.isSale))),
    soldAtTheTarget: plain(
      sumFills(judged.filter(({ order }) => order.isSale))
    ),
  }
}

/** A quantity is in hundredths of a contract, and a price in hundredths of a cent. */
const hundredth = (value: number): number => Math.round(value) / 100

const average = (one: LookAverage | null) =>
  one && {
    centsAContract: hundredth(one.average),
    plusOrMinusCents: one.margin === null ? null : hundredth(one.margin),
    ...{ orders: one.count, days: one.days },
  }

const plain = ({ orders, unknown, taken, waited }: FillSums) => {
  const part = ({ orders: count, qty }: FillSums["waited"]["sure"]) => ({
    ...{ orders: count, contracts: hundredth(qty) },
  })
  return {
    orders,
    bookNotKnown: unknown.no_book,
    arrivalNotKnown: unknown.no_arrival,
    takenAtOnce: {
      orders: taken.orders,
      contracts: hundredth(taken.qty),
      onOfferInTheBook: hundredth(taken.there),
      paidOverTheBook: average(taken.over),
    },
    waited: {
      filledForSure: part(waited.sure),
      onlyIfOthersLeft: part(waited.maybe),
      nobodyTradedThere: part(waited.never),
    },
  }
}
