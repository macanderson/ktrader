/**
 * How messages get into a session. Each waits in `next` until the model has read it, and is
 * taken off by its id: a turn has some in its prompt, gets others while it runs, and more can
 * come meanwhile.
 */
import { randomUUID } from "node:crypto"

import { introduction } from "./prompt"
import type { Tools } from "./sessions"
import type { Saved } from "./store"
import type { Turn, TurnEnd } from "./turn"

export interface Message {
  id: string
  text: string
}

export const messageOf = (text: string): Message => ({ id: randomUUID(), text })

/** The place of a session among those that work. */
export interface Place {
  /** Null while the checkout is made. */
  turn: Turn | null
  /** The ids of the messages that the turn was given. */
  given: Set<string>
  /** Whether Stella takes messages by now. From the first answer of the model on. */
  isListening: boolean
  /** One message after the other, so that they arrive in order. */
  passing: Promise<void>
}

export const newPlace = (): Place => ({
  turn: null,
  given: new Set(),
  isListening: false,
  passing: Promise.resolve(),
})

export interface Messages {
  /**
   * Runs Stella once. What waits is the prompt. A turn that was cut off, by a stop or with the
   * server, takes none: it goes on first, and what waits is passed into it.
   */
  turnOf(id: string, place: Place, withPrompt: boolean): Promise<TurnEnd>
  /**
   * Passes on, into the running turn, what waits and was not given to it. What Stella does not
   * take stays in `next`, for the next turn.
   */
  pass(id: string, place: Place): Promise<void>
}

export function openMessages({
  tools,
  need,
  change,
  guard,
}: {
  tools: Tools
  need: (id: string) => Saved
  change: (id: string, to: Partial<Saved>) => Saved
  /** Reports an error of `work` and goes on. */
  guard: (what: string, work: () => void) => void
}): Messages {
  const whistle = (id: string, stella: string, text: string) =>
    tools.run("stella", ["whistle", "--session", stella, "--", text], {
      cwd: tools.checkouts.folder(id),
      env: tools.envOf(need(id)),
      timeoutMs: 15_000,
    })

  async function passAll(id: string, place: Place): Promise<void> {
    for (;;) {
      const message = need(id).next.find((one) => !place.given.has(one.id))
      const stella = place.turn?.stella()
      if (!message || !stella || !place.isListening) return
      // Before the command: the model can have read it before the command is over.
      place.given.add(message.id)
      try {
        await whistle(id, stella, message.text)
      } catch (error) {
        place.given.delete(message.id)
        tools.report(`a message into the turn of ${id}`, error)
        return
      }
    }
  }
  const pass: Messages["pass"] = (id, place) =>
    (place.passing = place.passing.then(() => passAll(id, place)))

  return {
    pass,
    turnOf(id, place, withPrompt) {
      const session = need(id)
      const { stella, model, effort, dearestUsd = 0 } = session
      const given = withPrompt ? session.next : []
      place.given = new Set(given.map((message) => message.id))
      const heard = `what Stella said in ${id}`
      // Long outputs of tools are not in the log, so this is the least that it can be.
      const heardLetters =
        stella === null
          ? 0
          : [introduction(session), ...tools.store.entries(id)]
              .map((one) => (typeof one === "string" ? one : one.text).length)
              .reduce((sum, letters) => sum + letters, 0)
      const words = given.map(({ text }) => text).join("\n\n")
      const turn = tools.runTurn(
        {
          command: tools.stella,
          cwd: tools.checkouts.folder(id),
          env: tools.envOf(session),
          model,
          dearestUsd,
          heardLetters,
          limitMs: tools.turnLimitMs,
          overlay: effort && tools.overlayOf(effort),
          resume: stella,
          prompt:
            given.length === 0
              ? null
              : `${stella === null ? introduction(session) : ""}${words}`,
        },
        {
          onRead: (name) => {
            guard(heard, () => {
              const next = need(id).next.filter((one) => !given.includes(one))
              change(id, { stella: name, next })
            })
            place.isListening = true
            void pass(id, place)
          },
          onSteered: (said) => {
            guard(heard, () => {
              const { next } = need(id)
              const read = steeredBy(place, next, said)
              change(id, { next: next.filter((one) => one !== read) })
            })
          },
          onEntry: (entry) => {
            guard(heard, () => {
              tools.store.log(id, entry)
            })
          },
          onCost: (usd, isReported) => {
            guard(heard, () => {
              const { costUsd, isCostReported, dearestUsd = 0 } = need(id)
              change(id, {
                costUsd: costUsd + usd,
                isCostReported: isCostReported && isReported,
                dearestUsd: Math.max(dearestUsd, usd),
              })
            })
          },
        }
      )
      place.turn = turn
      return turn.ended
    },
  }
}

/** The message that Stella says it has read. It puts words of its own in front: `[whistle — ...] `. */
const steeredBy = (
  { given }: Place,
  next: readonly Message[],
  said: string
): Message | undefined =>
  next.find(
    ({ id, text }) =>
      given.has(id) && (said === text || said.endsWith(`] ${text}`))
  )
