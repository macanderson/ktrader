"use client"

/**
 * The users of this ktrader, for the super user alone: add somebody, send the invitation again, correct a name,
 * switch somebody off or on. `server/users/service.ts` does the work, and the agent has the same.
 */
import { Badge } from "@ktrader/ui/components/badge"
import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@ktrader/ui/components/dialog"
import { Skeleton } from "@ktrader/ui/components/skeleton"
import { type ChoiceCard, ChoiceCards } from "@ktrader/ui/kit/choice-cards"
import { TextField } from "@ktrader/ui/kit/field"
import { CheckIcon, TriangleAlertIcon, UserPlusIcon } from "lucide-react"
import * as React from "react"

import { AgentProblem, wordsOf } from "@/lib/agent/client"
import {
  type BotsThen,
  type Changed,
  fullName,
  type ListedUser,
  type UserChange,
  type UserList,
  type UserState,
} from "@/lib/users/api"
import {
  changeUserList,
  readUserList,
  saveOwnAddress,
} from "@/lib/users/client"

const DAY = new Intl.DateTimeFormat("en-US", { dateStyle: "medium" })

const STATES: Record<
  UserState,
  { words: string; look: "default" | "secondary" | "outline" }
> = {
  added: { words: "Not invited yet", look: "outline" },
  invited: { words: "Invited", look: "secondary" },
  active: { words: "Active", look: "default" },
  off: { words: "Switched off", look: "outline" },
}

/** When something last happened with somebody, in a few words. */
function since({ state, addedTs, invitedTs, lastTs }: ListedUser): string {
  if (lastTs !== null) return `Last signed in on ${DAY.format(lastTs)}`
  if (state === "invited" && invitedTs !== null)
    return `Invited on ${DAY.format(invitedTs)}, has not signed in yet`
  return `Added on ${DAY.format(addedTs)}`
}

interface Result {
  kind: "good" | "bad"
  text: string
}

/** What came of a change: what worked, and then what did not. */
const resultsOf = ({ said, problem }: Changed): Result[] => [
  { kind: "good", text: said },
  ...(problem === null ? [] : [{ kind: "bad" as const, text: problem }]),
]

/** The list, read once and after each change. Both controls of the page work on one. */
function useUserList() {
  const [list, setList] = React.useState<UserList | null>(null)
  const [results, setResults] = React.useState<Result[]>([])
  const [isBusy, setBusy] = React.useState(false)
  const [attempt, setAttempt] = React.useState(0)
  React.useEffect(() => {
    readUserList().then(setList, (error: unknown) =>
      setResults([{ kind: "bad", text: wordsOf(error) }])
    )
  }, [attempt])

  /** True when it was done. `onRefused` may take a refusal for itself. */
  async function run(
    work: () => Promise<Changed>,
    onRefused?: (problem: AgentProblem) => boolean
  ): Promise<boolean> {
    setBusy(true)
    setResults([])
    try {
      const changed = await work()
      setList(changed.list)
      setResults(resultsOf(changed))
      return true
    } catch (error) {
      const isTaken = error instanceof AgentProblem && onRefused?.(error)
      if (!isTaken) setResults([{ kind: "bad", text: wordsOf(error) }])
      return false
    } finally {
      setBusy(false)
    }
  }
  return {
    ...{ list, results, isBusy, run },
    again: () => {
      setResults([])
      setAttempt(attempt + 1)
    },
  }
}

function Results({ of }: { of: readonly Result[] }) {
  return (
    <div role="status" className="grid gap-2 empty:hidden">
      {of.map(({ kind, text }) => {
        const Icon = kind === "good" ? CheckIcon : TriangleAlertIcon
        return (
          <p
            key={text}
            className={
              kind === "good"
                ? "flex items-start gap-2 text-ui"
                : "flex items-start gap-2 rounded-lg bg-warn-wash p-3 text-ui"
            }
          >
            <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">{text}</span>
          </p>
        )
      })}
    </div>
  )
}

function Loading({ onAgain, of }: { onAgain: () => void; of: Result[] }) {
  if (of.length === 0)
    return (
      <div role="status" className="grid gap-4">
        <span className="sr-only">Loading the users</span>
        <Skeleton className="h-16" />
        <Skeleton className="h-16" />
      </div>
    )
  return (
    <div className="grid justify-items-start gap-3">
      <Results of={of} />
      <Button variant="outline" className="touch-target" onClick={onAgain}>
        Try again
      </Button>
    </div>
  )
}

type Open =
  | { kind: "add" }
  | { kind: "rename"; user: ListedUser }
  | { kind: "switch_off"; user: ListedUser; asks: string | null }

export function Users() {
  const { list, results, isBusy, run, again } = useUserList()
  const [open, setOpen] = React.useState<Open | null>(null)
  if (!list) return <Loading of={results} onAgain={again} />
  const close = (): void => setOpen(null)
  const change = (
    wanted: UserChange,
    onRefused?: (problem: AgentProblem) => boolean
  ) =>
    void run(() => changeUserList(wanted), onRefused).then((isDone) => {
      if (isDone) close()
    })
  const openForm = (next: Open): void => setOpen(next)

  return (
    <div className="grid gap-4">
      {!list.canMail && (
        <p className="flex items-start gap-2 rounded-lg bg-warn-wash p-3 text-ui">
          <TriangleAlertIcon
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0"
          />
          ktrader cannot send mail yet, so nobody can be invited or sign in by
          email. You can add people now and invite them later.
        </p>
      )}
      {list.users.length === 0 ? (
        <p className="rounded-lg border p-4 text-muted-foreground">
          You are the only one. Add somebody, and they get an invitation by mail
          and an empty account of their own.
        </p>
      ) : (
        <ul className="grid gap-3">
          {list.users.map((user) => (
            <li
              key={user.id}
              className="grid min-w-0 gap-3 rounded-lg border p-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium break-words">{fullName(user)}</p>
                  <p className="text-ui break-words text-muted-foreground">
                    {user.email}
                  </p>
                </div>
                <Badge variant={STATES[user.state].look}>
                  {STATES[user.state].words}
                </Badge>
              </div>
              <p className="text-xs text-muted-foreground">{since(user)}</p>
              <div className="flex flex-wrap gap-2">
                {(user.state === "invited" || user.state === "added") && (
                  <Button
                    variant="outline"
                    className="touch-target"
                    disabled={isBusy || !list.canMail}
                    onClick={() =>
                      change({ kind: "invite_again", id: user.id })
                    }
                  >
                    {user.state === "added"
                      ? "Send the invitation"
                      : "Send the invitation again"}
                  </Button>
                )}
                <Button
                  variant="outline"
                  className="touch-target"
                  disabled={isBusy}
                  onClick={() => openForm({ kind: "rename", user })}
                >
                  Change the name
                </Button>
                <Button
                  variant="outline"
                  className="touch-target"
                  disabled={isBusy}
                  onClick={() =>
                    user.state === "off"
                      ? change({ kind: "switch_on", id: user.id })
                      : openForm({ kind: "switch_off", user, asks: null })
                  }
                >
                  {user.state === "off" ? "Switch on" : "Switch off"}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div>
        <Button
          className="touch-target"
          disabled={isBusy}
          onClick={() => openForm({ kind: "add" })}
        >
          <UserPlusIcon aria-hidden="true" />
          Add a user
        </Button>
      </div>
      {/* With a window open it says so there. */}
      {!open && <Results of={results} />}
      <Dialog
        open={open !== null}
        onOpenChange={(isOpen) => !isOpen && close()}
      >
        <DialogContent>
          {open?.kind === "add" && (
            <PersonForm
              title="Add a user"
              about="They get an invitation by mail, and an account of their own that is empty: no Kalshi key, no bots and no strategies. They never see yours."
              button="Add and invite"
              isBusy={isBusy}
              results={results}
              onSave={(person) => change({ kind: "add", ...person })}
            />
          )}
          {open?.kind === "rename" && (
            <PersonForm
              title="Change the name"
              about={`For ${open.user.email ?? fullName(open.user)}. Is the address wrong? Then switch this user off and add them again.`}
              button="Save the name"
              user={open.user}
              isBusy={isBusy}
              results={results}
              onSave={({ firstName, lastName }) =>
                change({
                  ...{ kind: "rename", id: open.user.id },
                  ...{ firstName, lastName },
                })
              }
            />
          )}
          {open?.kind === "switch_off" && (
            <SwitchOff
              user={open.user}
              asks={open.asks}
              isBusy={isBusy}
              results={results}
              onSwitch={(bots) =>
                change(
                  {
                    ...{ kind: "switch_off", id: open.user.id },
                    ...(bots && { bots }),
                  },
                  ({ reason, message }) => {
                    if (reason !== "bots_trade") return false
                    openForm({ ...open, asks: message })
                    return true
                  }
                )
              }
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

/** A name, and for somebody new the address. */
function PersonForm({
  title,
  about,
  button,
  user,
  isBusy,
  results,
  onSave,
}: {
  title: string
  about: string
  button: string
  /** Left out for somebody new. */
  user?: ListedUser
  isBusy: boolean
  results: readonly Result[]
  onSave: (person: {
    firstName: string
    lastName: string
    email: string
  }) => void
}) {
  const [person, setPerson] = React.useState({
    firstName: user?.firstName ?? "",
    lastName: user?.lastName ?? "",
    email: user?.email ?? "",
  })
  const field = (name: keyof typeof person, label: string) => (
    <TextField
      label={label}
      value={person[name]}
      maxLength={name === "email" ? 254 : 60}
      disabled={isBusy}
      onChange={(value) =>
        setPerson((before) => ({ ...before, [name]: value }))
      }
    />
  )
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        onSave(person)
      }}
    >
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{about}</DialogDescription>
      </DialogHeader>
      {field("firstName", "First name")}
      {field("lastName", "Last name")}
      {!user && field("email", "Email address")}
      <Results of={results} />
      <DialogFooter>
        <Button
          type="submit"
          className="touch-target"
          disabled={
            isBusy ||
            person.firstName.trim() === "" ||
            (!user && person.email.trim() === "")
          }
        >
          {isBusy ? "One moment" : button}
        </Button>
      </DialogFooter>
    </form>
  )
}

const BOTS_THEN: readonly ChoiceCard<BotsThen>[] = [
  {
    value: "stop",
    label: "Stop their bots",
    detail: "Each cancels its orders and opens nothing new.",
  },
  {
    value: "keep",
    label: "Let their bots go on",
    detail: "They trade on, and this user cannot reach them.",
  },
]

function SwitchOff({
  user,
  asks,
  isBusy,
  results,
  onSwitch,
}: {
  user: ListedUser
  /** What the server wants to know first: bots of theirs trade. Null until it says so. */
  asks: string | null
  isBusy: boolean
  results: readonly Result[]
  onSwitch: (bots: BotsThen | null) => void
}) {
  const [bots, setBots] = React.useState<BotsThen>("stop")
  return (
    <div className="grid gap-4">
      <DialogHeader>
        <DialogTitle>Switch {fullName(user)} off?</DialogTitle>
        <DialogDescription>
          They are signed out on every device at once and cannot sign in again.
          Nothing of theirs is deleted, and you can switch them on again.
        </DialogDescription>
      </DialogHeader>
      {asks !== null && (
        <>
          <p role="alert" className="rounded-lg bg-warn-wash p-3 text-ui">
            {asks}
          </p>
          <ChoiceCards
            label="What happens with the bots"
            choices={BOTS_THEN}
            value={bots}
            disabled={isBusy}
            onChange={setBots}
          />
        </>
      )}
      <Results of={results} />
      <DialogFooter>
        <Button
          variant="destructive"
          className="touch-target"
          disabled={isBusy}
          onClick={() => onSwitch(asks === null ? null : bots)}
        >
          {isBusy ? "One moment" : "Switch off"}
        </Button>
      </DialogFooter>
    </div>
  )
}

/** The super user's own address. Empty until they enter it, and then a link signs them in as well. */
export function OwnAddress({ label, help }: { label: string; help: string }) {
  const { list, results, isBusy, run, again } = useUserList()
  const [typed, setTyped] = React.useState<string | null>(null)
  if (!list) return <Loading of={results} onAgain={again} />
  const value = typed ?? list.ownEmail ?? ""
  return (
    <form
      className="grid gap-3"
      onSubmit={(event) => {
        event.preventDefault()
        void run(() => saveOwnAddress(value)).then((isDone) => {
          if (isDone) setTyped(null)
        })
      }}
    >
      <TextField
        label={label}
        hint={help}
        fact={
          list.ownEmail === null
            ? "None yet. You sign in with the access key."
            : null
        }
        value={value}
        maxLength={254}
        disabled={isBusy}
        onChange={setTyped}
      />
      <div>
        <Button
          type="submit"
          variant="outline"
          className="touch-target"
          disabled={isBusy || value.trim() === (list.ownEmail ?? "")}
        >
          Save the address
        </Button>
      </div>
      <Results of={results} />
    </form>
  )
}
