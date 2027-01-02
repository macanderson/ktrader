"use client"

/**
 * The form for a Kalshi key, with the steps to make one. What is chosen or typed here stays in
 * this page until a button sends it, and is forgotten when the form closes. It goes into no
 * storage of the browser.
 *
 * The steps follow https://docs.kalshi.com/getting_started/api_keys and
 * https://docs.kalshi.com/getting_started/quick_start_authenticated_requests (read on
 * 2 January 2027). The help center has one article on the API, and it sends the reader there.
 * Kalshi's documents name the button in two ways and do not say whether the page asks what a key
 * may do. Its API does, so step 3 says "if".
 */
import { Button } from "@ktrader/ui/components/button"
import { Input } from "@ktrader/ui/components/input"
import { Textarea } from "@ktrader/ui/components/textarea"
import { Field, TextField } from "@ktrader/ui/kit/field"
import * as React from "react"

import type { FieldProblem } from "@/components/settings/kalshi-key"
import { type KeyGiven, MOST_KEY_TEXT } from "@/lib/kalshi-key"

const KALSHI_PROFILE = "https://kalshi.com/account/profile"
const EMPTY: KeyGiven = { keyId: "", privateKey: "", publicKey: "" }

export function KalshiKeyForm({
  isBusy,
  canSave,
  wrong,
  onCheck,
  onSave,
  onCancel,
}: {
  isBusy: boolean
  canSave: boolean
  wrong: FieldProblem | null
  onCheck: (given: KeyGiven) => void
  onSave: (given: KeyGiven) => void
  /** Null when there is nothing to go back to. */
  onCancel: (() => void) | null
}) {
  const [given, setGiven] = React.useState(EMPTY)
  const change = (part: Partial<KeyGiven>): void =>
    setGiven((before) => ({ ...before, ...part }))
  const problemOf = (field: keyof KeyGiven): string | null =>
    wrong?.field === field ? wrong.text : null
  const isComplete = given.keyId.trim() !== "" && given.privateKey.trim() !== ""

  return (
    <form
      className="grid gap-6"
      onSubmit={(event) => {
        event.preventDefault()
        if (canSave) onSave(given)
        else onCheck(given)
      }}
    >
      <Steps />
      <TextField
        label="API key ID"
        hint="Kalshi shows it beside the key. It is not secret."
        placeholder="1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d"
        maxLength={200}
        value={given.keyId}
        error={problemOf("keyId")}
        disabled={isBusy}
        onChange={(keyId) => change({ keyId })}
      />
      <KeyTextField
        label="Private key"
        hint="The file that Kalshi gave you when you made the key. It is encrypted before it is saved, and it is never shown again. ktrader sees by itself whether it is an Ed25519 or an RSA key."
        error={problemOf("privateKey")}
        isBusy={isBusy}
        onChange={(privateKey) => change({ privateKey })}
      />
      <KeyTextField
        label="Public key, if you have one"
        hint="You can leave this empty. Kalshi keeps the public key itself and ktrader does not need it. If you made the pair of keys yourself and have both files, ktrader checks that they belong together."
        error={problemOf("publicKey")}
        isBusy={isBusy}
        onChange={(publicKey) => change({ publicKey })}
      />
      <div className="flex flex-wrap gap-2">
        {canSave && (
          <Button
            type="submit"
            className="touch-target"
            disabled={isBusy || !isComplete}
          >
            Check and save
          </Button>
        )}
        <Button
          type={canSave ? "button" : "submit"}
          variant="outline"
          className="touch-target"
          disabled={isBusy || !isComplete}
          onClick={canSave ? () => onCheck(given) : undefined}
        >
          Only check
        </Button>
        {onCancel && (
          <Button
            type="button"
            variant="ghost"
            className="touch-target"
            disabled={isBusy}
            onClick={onCancel}
          >
            Cancel
          </Button>
        )}
      </div>
    </form>
  )
}

const Steps = () => (
  <div className="grid gap-2">
    <h3 className="text-ui font-medium">How to get a key from Kalshi</h3>
    <ol className="grid list-decimal gap-1.5 pl-5 text-ui text-soft marker:tabular-nums">
      <li>
        Sign in at Kalshi and open{" "}
        <a
          href={KALSHI_PROFILE}
          target="_blank"
          rel="noopener noreferrer"
          className="font-medium text-foreground underline underline-offset-4"
        >
          your account page
        </a>
        . Look for “API Keys”. It can also be under “Account &amp; security”.
      </li>
      <li>
        Choose the button to create a key and name it ktrader. If Kalshi asks
        for a type, Ed25519 and RSA both work here.
      </li>
      <li>
        If Kalshi asks what the key may do and you only want to look, choose
        read only.
      </li>
      <li>
        Before you close that page, copy the key ID and keep the file that
        Kalshi downloads. It holds the private key, and Kalshi gives it to you
        only once.
      </li>
      <li>Put the key ID into the first field and choose the file below.</li>
    </ol>
    <p className="text-ui text-soft">
      Treat the file like a password. Never send it to anybody, and never paste
      it into a chat.
    </p>
  </div>
)

/** A key as a file or as pasted text. What was pasted shows as dots, for whoever stands behind. */
function KeyTextField({
  label,
  hint,
  error,
  isBusy,
  onChange,
}: {
  label: string
  hint: string
  error: string | null
  isBusy: boolean
  onChange: (text: string) => void
}) {
  const [isPasting, setIsPasting] = React.useState(false)
  const [problem, setProblem] = React.useState<string | null>(null)

  async function take(file: File | undefined) {
    onChange("")
    setProblem(null)
    if (!file) return
    if (file.size > MOST_KEY_TEXT) {
      setProblem("This file is too large for a key. Choose the key file.")
      return
    }
    try {
      onChange(await file.text())
    } catch {
      setProblem("This file cannot be read. Choose it again, or paste the key.")
    }
  }

  return (
    <div className="grid justify-items-start gap-2">
      <Field
        label={label}
        hint={hint}
        error={problem ?? error}
        className="w-full"
      >
        {(control) =>
          isPasting ? (
            <Textarea
              {...control}
              rows={4}
              maxLength={MOST_KEY_TEXT}
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              data-1p-ignore
              className="max-h-40 font-mono [-webkit-text-security:disc]"
              disabled={isBusy}
              onChange={(event) => onChange(event.target.value)}
            />
          ) : (
            <Input
              {...control}
              type="file"
              className="h-auto min-h-9 py-1.5"
              disabled={isBusy}
              onChange={(event) => void take(event.target.files?.[0])}
            />
          )
        }
      </Field>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="h-auto p-0 touch-target"
        disabled={isBusy}
        aria-label={`${isPasting ? "Choose a file instead" : "Paste the text instead"}: ${label}`}
        onClick={() => {
          setIsPasting(!isPasting)
          setProblem(null)
          onChange("")
        }}
      >
        {isPasting ? "Choose a file instead" : "Paste the text instead"}
      </Button>
    </div>
  )
}
