"use client"

import { Button } from "@ktrader/ui/components/button"
import * as React from "react"

import { ask, post, wordsOf } from "@/lib/agent/client"
import { SIGN_IN_PATH, SIGN_OUT_EVERYWHERE_PATH } from "@/lib/owner/gate"

/** Ends every session of whoever presses it, this one too. */
export function SignOutEverywhere() {
  const [isBusy, setBusy] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  async function signOut(): Promise<void> {
    setBusy(true)
    setProblem(null)
    try {
      await ask(SIGN_OUT_EVERYWHERE_PATH, post({}))
      // A whole new page, so that nothing of this one stays.
      window.location.assign(SIGN_IN_PATH)
    } catch (error) {
      setProblem(wordsOf(error))
      setBusy(false)
    }
  }
  return (
    <div className="grid justify-items-start gap-2">
      <Button
        variant="outline"
        className="touch-target"
        disabled={isBusy}
        onClick={() => void signOut()}
      >
        {isBusy ? "Signing out" : "Sign out on every device"}
      </Button>
      <p
        role="alert"
        className="text-ui font-medium text-destructive empty:hidden"
      >
        {problem}
      </p>
    </div>
  )
}
