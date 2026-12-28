import { AccountSync } from "@/components/settings/account-sync"
import { NavRail } from "@/components/shell/nav-rail"
import { StatusBar } from "@/components/shell/status-bar"
import { TabBar } from "@/components/shell/tab-bar"

/**
 * Rail and status bar on a desktop, status bar and tabs on a phone, the page
 * in between. The settings have a shell of their own: see
 * `components/settings/shell.tsx`.
 */
export function AppShell({
  account,
  children,
}: {
  /** The menu of whoever is using the app. It sits at the end of the status bar. */
  account?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <>
      <AccountSync />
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
