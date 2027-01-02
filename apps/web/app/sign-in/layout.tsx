import { CroppedMark, Wordmark } from "@ktrader/ui/kit/brand"

/** Nobody has signed in yet, so there is nowhere to go and no price to show: only the brand and the form. */
export default function SignInLayout({ children }: LayoutProps<"/sign-in">) {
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
        {/* Without `self-start` the box stretches it and the name lands on the mint arm, where nobody can read it. */}
        <Wordmark className="h-6 self-start lg:h-8" />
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
}
