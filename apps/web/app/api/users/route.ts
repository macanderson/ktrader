import type { ChangeName } from "@ktrader/capabilities/registry"
import {
  type Check,
  isId,
  isText,
  oneOf,
  orMissing,
  shape,
} from "@ktrader/db/check"

import type { BotsThen, UserChange } from "../../../lib/users/api"
import { route } from "../../../server/http"
import { type OnRecord, recorded } from "../../../server/record/account"
import { storageOf } from "../../../server/storage"
import {
  changeUsers,
  readUsers,
  userTools,
} from "../../../server/users/service"

/** What each change is called in the record: the capability that does the same. */
const NAMES = {
  add: "user_add",
  invite_again: "user_invite_again",
  rename: "user_rename",
  switch_off: "user_switch_off",
  switch_on: "user_switch_on",
} as const satisfies Record<UserChange["kind"], OnRecord & ChangeName>

type Fields<K extends UserChange["kind"]> = Omit<
  Extract<UserChange, { kind: K }>,
  "kind"
>
const SHAPES: { [K in UserChange["kind"]]: Check<Fields<K>> } = {
  add: shape<Fields<"add">>({
    firstName: isText,
    lastName: isText,
    email: isText,
  }),
  invite_again: shape<Fields<"invite_again">>({ id: isId }),
  rename: shape<Fields<"rename">>({
    id: isId,
    firstName: isText,
    lastName: isText,
  }),
  switch_off: shape<Fields<"switch_off">>({
    id: isId,
    bots: orMissing(oneOf<BotsThen>({ stop: true, keep: true })),
  }),
  switch_on: shape<Fields<"switch_on">>({ id: isId }),
}
const isKind = oneOf<UserChange["kind"]>({
  add: true,
  invite_again: true,
  rename: true,
  switch_off: true,
  switch_on: true,
})
const isUserChange: Check<UserChange> = (value): value is UserChange => {
  if (typeof value !== "object" || value === null || !("kind" in value))
    return false
  return isKind(value.kind) && SHAPES[value.kind](value)
}

/** The users of this ktrader. The super user's alone. */
export const GET = route({ feature: "system" }, async ({ viewer }) => ({
  ok: true,
  value: await readUsers(userTools(viewer)),
}))

/** Adds a user, sends an invitation again, corrects a name, or switches a user off or on. */
export const POST = route(
  { feature: "system", changes: true, body: isUserChange },
  async ({ viewer, body: { kind, ...input }, body }) => {
    const tools = userTools(viewer)
    const { store } = storageOf(viewer)
    const done = await recorded(
      { ...tools, store },
      "page",
      NAMES[kind],
      input,
      () => changeUsers(tools, body)
    )
    return done.ok
      ? { ok: true, value: { ...done.value, list: await readUsers(tools) } }
      : done
  }
)
