"use client"

import * as React from "react"

import { askServer } from "@/app/bot/client"
import { ownerFetch } from "@/lib/owner/leave"

const OFFLINE =
  "ktrader's server did not answer. Check your connection and try again."

export interface Answered<T> {
  /** What an address said, also an earlier one while the next is on its way. */
  value: T | null
  problem: string | null
  /** The word of the refusal, such as `no_report`. */
  reason: string | null
  isReading: boolean
  /** Asks the same again. */
  again: () => void
}

/** The answer of one address. An answer that comes after the next question is dropped. */
export function useAnswer<T>(url: string): Answered<T> {
  const [times, setTimes] = React.useState(0)
  const key = `${times} ${url}`
  const [read, setRead] = React.useState<
    Pick<Answered<T>, "value" | "problem" | "reason"> & { key: string | null }
  >({ key: null, value: null, problem: null, reason: null })
  React.useEffect(() => {
    let isStale = false
    void askServer<T>(ownerFetch, url, {}).then((reply) => {
      if (isStale) return
      setRead((before) =>
        reply.ok
          ? { key, value: reply.value, problem: null, reason: null }
          : {
              ...{ key, value: before.value },
              ...(reply.refusal === "offline"
                ? { problem: OFFLINE, reason: null }
                : {
                    problem: reply.refusal.error,
                    reason: reply.refusal.reason,
                  }),
            }
      )
    })
    return () => {
      isStale = true
    }
  }, [url, key])
  return {
    ...read,
    isReading: read.key !== key,
    again: () => setTimes((before) => before + 1),
  }
}
