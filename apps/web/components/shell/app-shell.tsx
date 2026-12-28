"use client"

import { usePathname } from "next/navigation"

import { NavRail } from "@/components/shell/nav-rail"
import { StatusBar } from "@/components/shell/status-bar"
import { TabBar } from "@/components/shell/tab-bar"
import { SIGN_IN_PATH } from "@/lib/owner/gate"

/**
 * Rail and status bar on a desktop, status bar and tabs on a phone, the page
 * in between. The sign-in page stands alone: nobody has signed in yet, so
 * there is nowhere to go and no price to show, and no live data is asked for.
 */
export function AppShell({
  account,
  children,
}: {
  /** What the owner can do about their session. It sits at the end of the status bar. */
  account?: React.ReactNode
  children: React.ReactNode
}) {
  if (usePathname() === SIGN_IN_PATH)
    return (
      <main
        id="content"
        className="grid min-h-dvh place-items-center px-4 pt-[max(2.5rem,env(safe-area-inset-top))] pb-[max(2.5rem,env(safe-area-inset-bottom))]"
      >
        <div className="w-full max-w-md">{children}</div>
      </main>
    )
  return (
    <>
      <a
        href="#content"
        className="sr-only z-50 rounded-lg bg-primary font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:px-4 focus:py-3"
      >
        Skip to the page
      </a>
      <div className="flex min-h-dvh">
        <NavRail />
        <div className="flex min-w-0 flex-1 flex-col">
          <StatusBar account={account} />
          {/* Without scripts the page would say "Connecting" for ever. */}
          <noscript>
            <p className="border-b bg-warn-wash px-4 py-1.5 text-xs md:px-6">
              <strong className="font-semibold">
                Live prices need JavaScript.
              </strong>{" "}
              Turn it on in your browser, then load the page again.
            </p>
          </noscript>
          <main
            id="content"
            tabIndex={-1}
            className="mx-auto w-full max-w-[100rem] flex-1 px-4 pt-4 pb-[calc(5.5rem+env(safe-area-inset-bottom))] outline-none md:px-6 md:pt-6 md:pb-10"
          >
            {children}
          </main>
        </div>
      </div>
      <TabBar />
    </>
  )
}
