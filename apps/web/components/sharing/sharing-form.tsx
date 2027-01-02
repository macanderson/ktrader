"use client"

/** Who may use one strategy, and what they read of it. When somebody loses it while they trade it, that is said first. */
import { Button } from "@ktrader/ui/components/button"
import { Checkbox } from "@ktrader/ui/components/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { Textarea } from "@ktrader/ui/components/textarea"
import { LoadingSteps } from "@ktrader/ui/kit/brand"
import { Field, SwitchField, TextField } from "@ktrader/ui/kit/field"
import * as React from "react"

import { AgentProblem, wordsOf } from "@/lib/agent/client"
import type { SharingRow, SharingUser, StrategyUse } from "@/lib/sharing/api"
import { changeSharing } from "@/lib/sharing/client"
import { losingWith } from "@/lib/sharing/rows"
import { LONGEST_EXPLANATION, LONGEST_NAME } from "@/lib/sharing/sizes"

import { Uses } from "./sharing-uses"

const sameIds = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((id) => b.includes(id))

export function SharingForm({
  row,
  users,
  onChanged,
}: {
  row: SharingRow
  users: readonly SharingUser[]
  onChanged: () => Promise<void>
}) {
  const { strategy, title, offer } = row
  const [name, setName] = React.useState(offer?.name ?? "")
  const [explanation, setExplanation] = React.useState(offer?.explanation ?? "")
  const [isForAll, setForAll] = React.useState(offer?.isForAll ?? false)
  const [chosen, setChosen] = React.useState<readonly string[]>(
    offer?.users ?? []
  )
  const [losing, setLosing] = React.useState<StrategyUse[] | null>(null)
  const [isBusy, setBusy] = React.useState(false)
  const [said, setSaid] = React.useState<{ bad: boolean; text: string } | null>(
    null
  )
  const next = { isForAll, users: [...chosen] }
  const isGiven = isForAll || chosen.length > 0
  const lacksWords = name.trim() === "" || explanation.trim() === ""
  const isSame =
    name.trim() === (offer?.name ?? "") &&
    explanation.trim() === (offer?.explanation ?? "") &&
    isForAll === (offer?.isForAll ?? false) &&
    sameIds(chosen, offer?.users ?? [])

  async function save(seen: StrategyUse[]): Promise<void> {
    setBusy(true)
    setSaid(null)
    try {
      const text = await changeSharing({
        ...{ strategy, ...next, name, explanation },
        seen: seen.map(({ userId }) => userId),
      })
      setSaid({ bad: false, text })
      setLosing(null)
      await onChanged()
    } catch (error) {
      setLosing(null)
      setSaid({ bad: true, text: wordsOf(error) })
      // Somebody began to trade it since this page was read.
      if (error instanceof AgentProblem && error.reason === "in_use")
        await onChanged()
    }
    setBusy(false)
  }
  const ask = (): void => {
    const found = losingWith(row, next)
    if (found.length > 0) setLosing(found)
    else void save([])
  }

  return (
    <form
      aria-label={`Who can trade ${title}`}
      className="grid gap-5"
      onSubmit={(event) => {
        event.preventDefault()
        ask()
      }}
    >
      <TextField
        label="Name for users"
        hint="What they call it, in plain words. They never see the name that you use."
        value={name}
        onChange={setName}
        maxLength={LONGEST_NAME}
        disabled={isBusy}
      />
      <Field
        label="What it does, for users"
        hint="One to three plain sentences. They do not see the exact rule, so do not write it here. Promise no profit."
      >
        {(control) => (
          <Textarea
            {...control}
            value={explanation}
            maxLength={LONGEST_EXPLANATION}
            disabled={isBusy}
            onChange={(event) => {
              setExplanation(event.target.value)
            }}
          />
        )}
      </Field>
      <SwitchField
        label="All users"
        hint="Everybody who uses this ktrader can trade it, also those who come later."
        checked={isForAll}
        onChange={setForAll}
        disabled={isBusy}
      />
      {!isForAll && users.length > 0 && (
        <fieldset className="grid gap-2" disabled={isBusy}>
          <legend className="mb-2 text-ui font-medium text-soft">
            Only these users
          </legend>
          {users.map((user) => (
            <UserBox
              key={user.userId}
              user={user}
              isChosen={chosen.includes(user.userId)}
              isDisabled={isBusy}
              onChange={(isChosen) => {
                setChosen(
                  isChosen
                    ? [...chosen, user.userId]
                    : chosen.filter((id) => id !== user.userId)
                )
              }}
            />
          ))}
        </fieldset>
      )}
      <div className="grid justify-items-start gap-2">
        <Button
          type="submit"
          className="touch-target"
          disabled={isBusy || isSame || lacksWords}
        >
          {isBusy && <LoadingSteps aria-hidden="true" />}
          Save
        </Button>
        {lacksWords && isGiven && (
          <p className="text-xs text-muted-foreground">
            Give it a name and say what it does first.
          </p>
        )}
        {said && (
          <p role={said.bad ? "alert" : "status"} className="text-ui">
            {said.text}
          </p>
        )}
      </div>
      <Dialog
        open={losing !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen && !isBusy) setLosing(null)
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Somebody trades this now</DialogTitle>
            <DialogDescription>
              When you stop sharing it, their bot buys nothing new. What it
              holds is handled by the strategy&apos;s own rule until it is over,
              and their page tells them.
            </DialogDescription>
          </DialogHeader>
          <Uses usedBy={losing ?? []} />
          <DialogFooter>
            <Button
              variant="outline"
              className="touch-target"
              disabled={isBusy}
              onClick={() => {
                setLosing(null)
              }}
            >
              Keep sharing
            </Button>
            <Button
              className="touch-target"
              disabled={isBusy}
              onClick={() => void save(losing ?? [])}
            >
              Stop sharing
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  )
}

function UserBox({
  user,
  isChosen,
  isDisabled,
  onChange,
}: {
  user: SharingUser
  isChosen: boolean
  isDisabled: boolean
  onChange: (isChosen: boolean) => void
}) {
  const id = React.useId()
  return (
    <div className="flex items-center gap-3">
      <Checkbox
        id={id}
        checked={isChosen}
        disabled={isDisabled}
        onCheckedChange={onChange}
      />
      <label htmlFor={id} className="min-w-0 py-1 break-words">
        {user.name}
      </label>
    </div>
  )
}
