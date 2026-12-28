import { LogOutIcon } from "lucide-react"
import { connection } from "next/server"
import { Suspense } from "react"

import { lockState } from "@/app/owner"
import { SIGN_OUT_PATH } from "@/lib/owner/gate"

/**
 * The way out, at the end of the status bar. Only a locked deployment has one:
 * without a lock nobody signed in. Whether there is a lock is looked up when
 * the page is asked for, not when it was built.
 */
export function Account() {
  return (
    <Suspense fallback={null}>
      <SignOut />
    </Suspense>
  )
}

async function SignOut() {
  await connection()
  if (lockState() !== "locked") return null
  return (
    // A plain form: signing out works before any script has loaded, and after one has failed.
    <form method="post" action={SIGN_OUT_PATH} className="-mr-2 shrink-0">
      <button
        type="submit"
        className="flex h-9 items-center gap-1.5 rounded-lg px-2 font-medium whitespace-nowrap text-muted-foreground transition-colors duration-150 touch-target hover:bg-muted hover:text-foreground"
      >
        <LogOutIcon aria-hidden="true" className="size-4" />
        <span className="max-md:sr-only">Sign out</span>
      </button>
    </form>
  )
}
