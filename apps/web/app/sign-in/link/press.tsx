"use client"

import { Button, buttonVariants } from "@ktrader/ui/components/button"
import { cn } from "@ktrader/ui/lib/utils"
import * as React from "react"

import { SIGN_IN_LINK_PATH, SIGN_IN_PATH } from "@/lib/owner/gate"
import { pressLink } from "@/lib/owner/sign-in"

const onHash = (listener: () => void): (() => void) => {
  window.addEventListener("hashchange", listener)
  return () => window.removeEventListener("hashchange", listener)
}
const tokenHere = (): string => window.location.hash.slice(1)
const nothing = () => null

type Step =
  | { kind: "ready"; problem?: string }
  | { kind: "sending" }
  | { kind: "code"; code: string }
  | { kind: "over"; why: string }

const NOT_WHOLE =
  "The address of this page is not whole. Open the link from the mail once more, or ask for a new one."

/** The button behind a link of a mail, and what came of it. */
export function PressLink() {
  const token = React.useSyncExternalStore(onHash, tokenHere, nothing)
  const [step, setStep] = React.useState<Step>({ kind: "ready" })
  const title = React.useRef<HTMLHeadingElement>(null)

  React.useEffect(() => {
    if (step.kind === "code" || step.kind === "over") title.current?.focus()
  }, [step.kind])

  async function press(link: string): Promise<void> {
    setStep({ kind: "sending" })
    const reply = await pressLink(link, (input, init) => fetch(input, init))
    if (reply.ok && reply.value.kind === "signed_in")
      return window.location.replace("/")
    if (!reply.ok && reply.reason !== "link_over")
      // The link is as good as before, such as after a moment without a connection.
      return setStep({ kind: "ready", problem: reply.problem })
    // It is used up, so it need not stay in the address and in the history.
    window.history.replaceState(null, "", SIGN_IN_LINK_PATH)
    if (!reply.ok) return setStep({ kind: "over", why: reply.problem })
    if (reply.value.kind === "code")
      setStep({ kind: "code", code: reply.value.code })
  }

  const heading = (words: string) => (
    <h1 ref={title} tabIndex={-1} className="text-3xl headline outline-none">
      {words}
    </h1>
  )

  if (step.kind === "code")
    return (
      <>
        {heading("Type this code on your other device")}
        <p className="mt-2 text-muted-foreground">
          You asked for the link on another device or in another browser. Go
          back there, to the page that says Check your email, and type this
          code.
        </p>
        <p className="my-8 rounded-xl border bg-card py-6 text-center text-5xl font-semibold tracking-widest tabular-nums">
          {/* Read out digit by digit, and copied without the gap. */}
          <span className="sr-only">{step.code.split("").join(" ")}</span>
          <span aria-hidden="true">
            {step.code.slice(0, 3)}
            <span className="ml-3">{step.code.slice(3)}</span>
          </span>
        </p>
        <p className="text-muted-foreground">
          The code works for 10 minutes. Give it to nobody, also not to somebody
          who calls or writes to you. Did you not ask to sign in? Then close
          this page.
        </p>
        <NewLink>Is that page gone? Sign in on this device</NewLink>
      </>
    )
  if (step.kind === "over" || token === "")
    return (
      <>
        {heading("This link does not work any more")}
        <p className="mt-2 mb-6 text-muted-foreground">
          {step.kind === "over" ? step.why : NOT_WHOLE}
        </p>
        <a
          href={SIGN_IN_PATH}
          className={cn(buttonVariants(), "h-11 w-full px-4")}
        >
          Get a new link
        </a>
      </>
    )
  const isReady = token !== null && step.kind === "ready"
  return (
    <>
      {heading("Sign in to ktrader")}
      <p className="mt-2 mb-6 text-muted-foreground">
        Press the button to go on.
      </p>
      {step.kind === "ready" && step.problem && (
        <p role="alert" className="mb-4 rounded-lg bg-warn-wash p-3">
          {step.problem}
        </p>
      )}
      <Button
        disabled={!isReady}
        className="h-11 w-full px-4"
        onClick={() => {
          if (token) void press(token)
        }}
      >
        {step.kind === "sending" ? "Signing in" : "Sign in"}
      </Button>
    </>
  )
}

const NewLink = ({ children }: { children: string }) => (
  <a
    href={SIGN_IN_PATH}
    className={cn(
      buttonVariants({ variant: "ghost" }),
      "mt-6 h-11 w-full text-muted-foreground"
    )}
  >
    {children}
  </a>
)
