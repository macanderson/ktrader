import { connection } from "next/server"
import { Suspense } from "react"

import { lockState } from "@/app/owner"
import { UserAvatar } from "@/components/shell/user-avatar"
import { UserMenu } from "@/components/shell/user-menu"
import { SIGN_OUT_PATH } from "@/lib/owner/gate"
import { pageReading } from "@/server/pages/ask"

type Place = React.ComponentProps<typeof UserMenu>["place"]

/**
 * The menu of whoever is using the app. Who that is, and whether there is a
 * lock to sign out of, is looked up when the page is asked for, not when it was
 * built.
 */
export function Account({ place }: { place: Place }) {
  return (
    <Suspense
      fallback={
        <div className="flex shrink-0 items-center gap-2">
          <UserAvatar />
          {/* Without scripts the menu never takes this place, so this is the way out. */}
          <noscript>
            <form method="post" action={SIGN_OUT_PATH}>
              <button
                type="submit"
                className="rounded-lg px-2 font-medium touch-target hover:bg-muted"
              >
                Sign out
              </button>
            </form>
          </noscript>
        </div>
      }
    >
      <Menu place={place} />
    </Suspense>
  )
}

async function Menu({ place }: { place: Place }) {
  await connection()
  const read = await pageReading("account", null)
  return (
    <UserMenu
      // A backend that does not answer leaves the way to the settings and out.
      name={read.ok ? read.value.name : "Account"}
      canSignOut={lockState() === "locked"}
      place={place}
    />
  )
}
