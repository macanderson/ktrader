"use client"

import { Button } from "@ktrader/ui/components/button"
import { MailIcon } from "lucide-react"
import * as React from "react"

import { askedFor, noteAsked, onAsked } from "@/lib/owner/asked"

import { AskForm, CheckMail } from "./mail-form"
import { KeyForm } from "./key-form"

const nothing = () => null

/**
 * The two ways in: a link by mail, which is for everybody, and the access key, which is the owner's and works
 * without mail and without a database. Waiting for a link survives that the page is loaded again.
 */
export function SignInWays({
  next,
  isOver,
}: {
  /** Where to go afterwards: a page of this site, checked on the server. */
  next: string
  /** Whether a session ended that the browser still had. */
  isOver: boolean
}) {
  const asked = React.useSyncExternalStore(onAsked, askedFor, nothing)
  const [way, setWay] = React.useState<"mail" | "key">("mail")
  // Not on arrival: a phone would open its keyboard over the page before anybody has read it.
  const [hasChanged, setHasChanged] = React.useState(false)
  const [note, setNote] = React.useState<string | null>(null)

  if (way === "mail" && asked !== null)
    return (
      <CheckMail email={asked} next={next} onBack={() => noteAsked(null)} />
    )
  return (
    <>
      <h1 className="text-3xl headline">Sign in</h1>
      {isOver && (
        <p role="status" className="mt-3 rounded-lg bg-muted p-3">
          You were signed out. Sign in again to go on.
        </p>
      )}
      <p className="mt-2 mb-6 text-muted-foreground">
        {way === "mail"
          ? "Type your email address. We send you a link that signs you in, so you need no password."
          : "The access key is for the owner of this ktrader."}
      </p>
      {way === "mail" ? (
        <AskForm
          isChosen={hasChanged}
          onNoMail={(why) => {
            setNote(why)
            setWay("key")
            setHasChanged(true)
          }}
        />
      ) : (
        <>
          {note && (
            <p role="status" className="mb-4 rounded-lg bg-warn-wash p-3">
              {note} Use the access key.
            </p>
          )}
          <KeyForm isChosen={hasChanged} next={next} />
        </>
      )}
      <Button
        variant="ghost"
        className="mt-4 h-11 w-full text-muted-foreground"
        onClick={() => {
          setNote(null)
          setWay(way === "mail" ? "key" : "mail")
          setHasChanged(true)
        }}
      >
        {way === "key" && <MailIcon aria-hidden="true" />}
        {way === "mail" ? "Use the access key" : "Use an email address"}
      </Button>
    </>
  )
}
