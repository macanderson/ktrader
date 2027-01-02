"use client"

import { Button } from "@ktrader/ui/components/button"
import { Input } from "@ktrader/ui/components/input"
import { Field } from "@ktrader/ui/kit/field"
import * as React from "react"

import { signIn } from "@/lib/owner/sign-in"

const NOTHING_TYPED = "Type the access key first."

/** One field and one button. On success the page that was asked for is loaded anew, with the session. */
export function KeyForm({
  isChosen,
  next,
}: {
  /** Whether somebody just changed to this form. Then they can type at once. */
  isChosen: boolean
  /** Where to go afterwards: a page of this site, checked on the server. */
  next: string
}) {
  const [key, setKey] = React.useState("")
  const [isSending, setSending] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)
  const field = React.useRef<HTMLInputElement>(null)

  /** Says what is wrong where a screen reader hears it: on the field, which reads its note. */
  function refuse(why: string): void {
    setProblem(why)
    field.current?.focus()
  }

  async function submit(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    if (isSending) return
    if (key.trim() === "") return refuse(NOTHING_TYPED)
    setSending(true)
    setProblem(null)
    const reply = await signIn(key, (input, init) => fetch(input, init))
    // A whole new page: everything that was drawn without a session is left behind.
    if (reply.ok) return window.location.assign(next)
    setSending(false)
    refuse(reply.problem)
  }

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-4">
      {/* For a password manager, which files a key under a name. */}
      <input
        type="text"
        name="username"
        autoComplete="username"
        value="ktrader owner"
        readOnly
        hidden
      />
      <Field
        label="Access key"
        hint="The value of OWNER_ACCESS_KEY in this deployment's settings."
        error={problem}
      >
        {(control) => (
          <Input
            {...control}
            ref={field}
            autoFocus={isChosen}
            type="password"
            name="key"
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            value={key}
            onChange={(event) => {
              setKey(event.target.value)
              setProblem(null)
            }}
            className="h-11"
          />
        )}
      </Field>
      <Button type="submit" disabled={isSending} className="h-11 px-4">
        {isSending ? "Signing in" : "Sign in"}
      </Button>
    </form>
  )
}
