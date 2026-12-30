import { describe, expect, it } from "vitest"

import {
  callProblem,
  CAPABILITY_EFFECTS,
  capabilityProblem,
  PERSON_ONLY,
} from "./capability"
import type {
  Caller,
  Capability,
  CapabilityCall,
  CapabilityEffect,
} from "./capability"

const ACCOUNT = "account-1"
const PERSON: Caller = { kind: "person", accountId: ACCOUNT, userId: "user-1" }
const AGENT: Caller = { kind: "agent", accountId: ACCOUNT, agentId: "agent-1" }
const PAPER = { id: "bot-paper", realMoney: false }
const REAL = { id: "bot-real", realMoney: true }

const capability = (
  effect: CapabilityEffect,
  changes: Partial<Capability> = {}
): Capability => ({
  id: `do_${effect}`,
  title: `Do the ${effect} thing`,
  effect,
  onBot: effect === "setting" || effect === "strategy" || effect === "power",
  ...changes,
})

const call = (
  { onBot }: Capability,
  changes: Partial<CapabilityCall> = {}
): CapabilityCall => ({
  accountId: ACCOUNT,
  bot: onBot ? PAPER : null,
  ...changes,
})

describe("what an agent may do", () => {
  it("is everything but sending money away", () => {
    expect(PERSON_ONLY).toEqual(["money"])
    for (const effect of CAPABILITY_EFFECTS) {
      const one = capability(effect)
      for (const bot of one.onBot ? [PAPER, REAL] : [null])
        expect(
          callProblem(AGENT, one, call(one, { bot }))?.code ?? null,
          effect
        ).toBe(effect === "money" ? "person_required" : null)
    }
  })

  it("does not include money, and the refusal says where a person does it", () => {
    const one = capability("money", { title: "Change the payout address" })
    expect(callProblem(AGENT, one, call(one))?.reason).toBe(
      "Only a signed-in person can do this. Open ktrader to change the payout address."
    )
  })
})

it("keeps the lock shut for a caller of a kind that is not known", () => {
  const one = capability("money")
  const stranger = { ...AGENT, kind: "service" } as unknown as Caller
  expect(callProblem(stranger, one, call(one))?.code).toBe("person_required")
})

it("lets a signed-in person do everything", () => {
  for (const effect of CAPABILITY_EFFECTS) {
    const one = capability(effect)
    expect(callProblem(PERSON, one, call(one)), effect).toBeNull()
  }
})

it.each([PERSON, AGENT])(
  "keeps a $kind to its own account and to calls that name the right thing",
  (caller) => {
    for (const effect of CAPABILITY_EFFECTS) {
      const one = capability(effect)
      expect(
        callProblem(caller, one, call(one, { accountId: "account-2" }))?.code
      ).toBe("other_account")
      expect(
        callProblem(caller, one, call(one, { bot: one.onBot ? null : PAPER }))
          ?.code
      ).toBe("bad_call")
    }
  }
)

describe("capabilityProblem", () => {
  it("takes one of every effect", () => {
    for (const effect of CAPABILITY_EFFECTS)
      expect(capabilityProblem(capability(effect)), effect).toBeNull()
  })

  it.each<[Partial<Capability>, RegExp]>([
    [{ id: "Do-it" }, /lowercase words with underscores/],
    [{ title: " " }, /needs a title/],
    [{ effect: "strategy", onBot: false }, /acts on one bot/],
  ])("refuses %o", (changes, words) => {
    expect(capabilityProblem(capability("setting", changes))).toMatch(words)
  })
})
