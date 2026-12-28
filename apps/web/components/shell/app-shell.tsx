import { NavRail } from "@/components/shell/nav-rail"
import { StatusBar } from "@/components/shell/status-bar"
import { TabBar } from "@/components/shell/tab-bar"

/** Rail and status bar on a desktop, status bar and tabs on a phone, the page in between. */
export function AppShell({ children }: { children: React.ReactNode }) {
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
          <StatusBar />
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
