"use client"

import * as React from "react"

import { askServer } from "@/app/bot/client"
import { ownerFetch } from "@/lib/owner/leave"

import type { ScoreBook } from "./picked"

/**
 * The K scores, for a page where strategies are picked. Asked for once, when `isWanted` is
 * true for the first time: the server reads every test for them. Null until they are there,
 * and picking works without them.
 */
export function useScores(isWanted: boolean): ScoreBook | null {
  const [scores, setScores] = React.useState<ScoreBook | null>(null)
  const isMissing = isWanted && scores === null
  React.useEffect(() => {
    if (!isMissing) return
    let isShown = true
    void askServer<{ scores: ScoreBook }>(ownerFetch, "/api/trading", {}).then(
      (reply) => {
        if (isShown && reply.ok) setScores(reply.value.scores)
      }
    )
    return () => {
      isShown = false
    }
  }, [isMissing])
  return scores
}
