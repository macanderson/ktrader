"use client"

import { CroppedMark, Wordmark } from "@ktrader/ui/kit/brand"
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
        className="grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-2 lg:grid-rows-1"
      >
        {/* Black in both themes, like the app's icon. */}
        <div className="dark relative isolate flex min-h-56 flex-col justify-between gap-10 overflow-hidden bg-background px-6 pt-[max(1.5rem,env(safe-area-inset-top))] pb-6 text-foreground lg:min-h-0 lg:p-12">
          <CroppedMark
            className="-top-[45%] left-20 h-[190%] text-raised md:left-1/3 lg:-top-[70%] lg:-right-[30%] lg:left-auto lg:h-[165%]"
            armClassName="fill-up-mark"
          />
          <Wordmark className="h-6 lg:h-8" />
          <div>
            <p className="max-w-[7ch] text-[clamp(2.5rem,6.5vw,6rem)] headline leading-[0.94]">
              The price is wrong.
            </p>
            <p className="mt-3 text-soft lg:text-lg">
              Signals and bots for Kalshi
            </p>
          </div>
        </div>
        <div className="grid place-items-center px-6 pt-8 pb-[max(2.5rem,env(safe-area-inset-bottom))]">
          <div className="w-full max-w-md max-lg:self-start">{children}</div>
        </div>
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
