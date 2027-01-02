import { Wordmark } from "@ktrader/ui/kit/brand"

import { Account } from "@/components/shell/account"

/** A frame with nothing in it but the way out: whoever gets a strategy shared has this one page. */
export default function SharedLayout({ children }: LayoutProps<"/shared">) {
  return (
    <>
      <header className="border-b pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 max-w-3xl items-center justify-between px-4 md:px-6">
          <Wordmark className="h-5" />
          <Account place="bar" />
        </div>
      </header>
      <main
        id="content"
        className="mx-auto w-full max-w-3xl px-4 pt-6 pb-[max(2.5rem,env(safe-area-inset-bottom))] md:px-6 md:pt-10"
      >
        {children}
      </main>
    </>
  )
}
