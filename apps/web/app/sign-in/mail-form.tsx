"use client"

import { Button } from "@ktrader/ui/components/button"
import { Input } from "@ktrader/ui/components/input"
import { Field } from "@ktrader/ui/kit/field"
import * as React from "react"

import { noteAsked } from "@/lib/owner/asked"
import {
  askForLink,
  isSignedInNow,
  type LinkAnswer,
  type Reply,
  typeCode,
} from "@/lib/owner/sign-in"

const send: typeof fetch = (input, init) => fetch(input, init)

/** One request at a time, and what was wrong with the last one. */
function useSending() {
  const [isSending, setSending] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  async function run(
    work: () => Promise<Reply<LinkAnswer>>
  ): Promise<Reply<LinkAnswer> | null> {
    if (isSending) return null
    setSending(true)
    setProblem(null)
    const reply = await work()
    setSending(false)
    if (!reply.ok) setProblem(reply.problem)
    return reply
  }
  return { isSending, problem, setProblem, run }
}

/** Step one: the address. */
export function AskForm({
  isChosen,
  onNoMail,
}: {
  /** Whether somebody just changed to this form. Then they can type at once. */
  isChosen: boolean
  /** This ktrader cannot send mail. Gets the sentence that says so. */
  onNoMail: (why: string) => void
}) {
  const [email, setEmail] = React.useState("")
  const { isSending, problem, setProblem, run } = useSending()
  const field = React.useRef<HTMLInputElement>(null)

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    const typed = email.trim()
    if (typed === "") {
      setProblem("Type your email address first.")
      return field.current?.focus()
    }
    const reply = await run(() => askForLink(typed, send))
    if (!reply) return
    if (reply.ok) return noteAsked(typed)
    if (reply.reason === "no_mail") return onNoMail(reply.problem)
    field.current?.focus()
  }

  return (
    <form
      noValidate
      onSubmit={(event) => void submit(event)}
      className="grid gap-4"
    >
      <Field label="Email address" error={problem}>
        {(control) => (
          <Input
            {...control}
            ref={field}
            autoFocus={isChosen}
            type="email"
            name="email"
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            value={email}
            onChange={(event) => {
              setEmail(event.target.value)
              setProblem(null)
            }}
            className="h-11"
          />
        )}
      </Field>
      <Button type="submit" disabled={isSending} className="h-11 px-4">
        {isSending ? "One moment" : "Continue"}
      </Button>
    </form>
  )
}

/** Step two: the mail is on its way. The link signs this browser in, or gives a code to type here. */
export function CheckMail({
  email,
  next,
  onBack,
}: {
  email: string
  next: string
  onBack: () => void
}) {
  const [code, setCode] = React.useState("")
  const [isSentAgain, setSentAgain] = React.useState(false)
  const { isSending, problem, setProblem, run } = useSending()
  const title = React.useRef<HTMLHeadingElement>(null)
  const field = React.useRef<HTMLInputElement>(null)

  const goOn = React.useCallback((): void => {
    noteAsked(null)
    // A whole new page: everything that was drawn without a session is left behind.
    window.location.assign(next)
  }, [next])

  // A screen reader goes on here, and the keyboard of a phone stays away.
  React.useEffect(() => title.current?.focus(), [])

  // The link was pressed in another tab of this browser: this one goes on by itself when it is looked at.
  React.useEffect(() => {
    const look = (): void => {
      if (document.visibilityState !== "visible") return
      void isSignedInNow(send).then((isIn) => {
        if (isIn) goOn()
      })
    }
    document.addEventListener("visibilitychange", look)
    window.addEventListener("focus", look)
    return () => {
      document.removeEventListener("visibilitychange", look)
      window.removeEventListener("focus", look)
    }
  }, [goOn])

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (!/^\d{6}$/.test(code.replace(/\s/g, ""))) {
      setProblem(
        "The code has six digits. It is on the page that the link opened."
      )
      return field.current?.focus()
    }
    const reply = await run(() => typeCode(code, send))
    if (reply?.ok) return goOn()
    field.current?.focus()
  }

  return (
    <>
      <h1 ref={title} tabIndex={-1} className="text-3xl headline outline-none">
        Check your email
      </h1>
      <p className="mt-2 text-muted-foreground">
        If <strong className="break-words text-foreground">{email}</strong> may
        use ktrader, a mail with a link is on its way. Open the mail and press
        the button in it. The link works for 15 minutes.
      </p>
      <p className="mt-3 text-muted-foreground">
        Nothing there after a few minutes? Look in the folder for junk mail, and
        check that the address above is right.
      </p>
      <form
        noValidate
        onSubmit={(event) => void submit(event)}
        className="mt-8 grid gap-4 border-t pt-6"
      >
        <p className="text-muted-foreground">
          Did you open the link on another device? It shows a code there. Type
          it here.
        </p>
        <Field label="Code" error={problem}>
          {(control) => (
            <Input
              {...control}
              ref={field}
              name="code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              value={code}
              onChange={(event) => {
                setCode(event.target.value)
                setProblem(null)
              }}
              className="h-11 text-lg tracking-widest tabular-nums"
            />
          )}
        </Field>
        <Button type="submit" disabled={isSending} className="h-11 px-4">
          {isSending ? "One moment" : "Sign in"}
        </Button>
      </form>
      <div className="mt-4 grid grid-cols-2 gap-2">
        <Button
          variant="ghost"
          disabled={isSending}
          className="h-11 text-muted-foreground"
          onClick={() => {
            setSentAgain(false)
            void run(() => askForLink(email, send)).then((reply) =>
              setSentAgain(reply?.ok === true)
            )
          }}
        >
          Send it again
        </Button>
        <Button
          variant="ghost"
          className="h-11 text-muted-foreground"
          onClick={onBack}
        >
          Change the address
        </Button>
      </div>
      <p role="status" className="mt-2 text-center text-ui empty:hidden">
        {isSentAgain && "We sent it again. Use the newest mail."}
      </p>
    </>
  )
}
