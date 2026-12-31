"use client"

import * as React from "react"

import { askServer } from "@/app/bot/client"
import type { Trading } from "@/app/trading/model"
import { ownerFetch } from "@/lib/owner/leave"

import type { ScoreBook } from "./picked"

/** What a page needs where strategies are picked. */
export interface Picks {
  /** The K scores. Null until they have been read: picking works without them. */
  scores: ScoreBook | null
  /** The strategies that the owner deleted, by `bodyHash`. Empty until they have been read. */
  gone: readonly string[]
}

const NOT_READ: Picks = { scores: null, gone: [] }

/**
 * Asked for once, when `isWanted` is true for the first time: the server reads every test
 * for the scores.
 */
export function usePicks(isWanted: boolean): Picks {
  const [picks, setPicks] = React.useState(NOT_READ)
  const isMissing = isWanted && picks === NOT_READ
  React.useEffect(() => {
    if (!isMissing) return
    let isShown = true
    void askServer<Pick<Trading, "scores" | "gone">>(
      ownerFetch,
      "/api/trading",
      {}
    ).then((reply) => {
      if (!isShown || !reply.ok) return
      const { scores, gone } = reply.value
      setPicks({ scores, gone })
    })
    return () => {
      isShown = false
    }
  }, [isMissing])
  return picks
}
