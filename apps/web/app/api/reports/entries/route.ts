import { isText, oneOf, shape } from "@ktrader/db/check"
import type { Check } from "@ktrader/db/check"

import { route } from "../../../../server/http"
import {
  addEntries,
  readEntries,
  removeEntry,
} from "../../../../server/statements"
import { storageOf } from "../../../../server/storage"
import {
  entriesOfFile,
  type Entry,
  type EntryKind,
} from "../../../reports/entries"

/** What the form sends: one line, a file with many, or the id of one to take back. */
type Change = { add: Entry } | { file: string } | { remove: string }

const isAdd = shape<{ add: Entry }>({
  add: shape<Entry>({
    ...{ day: isText, amount: isText, note: isText },
    kind: oneOf<EntryKind>({
      ...{ interest: true, credit: true, deposit: true, withdrawal: true },
      ...{ move_in: true, move_out: true },
    }),
  }),
})
const isFile = shape<{ file: string }>({ file: isText })
const isRemove = shape<{ remove: string }>({ remove: isText })
const isChange: Check<Change> = (value): value is Change =>
  isAdd(value) || isFile(value) || isRemove(value)

/** What whoever asks has entered, the newest first. */
export const GET = route({ feature: "practice_bot" }, async ({ viewer }) => ({
  ok: true,
  value: await readEntries(storageOf(viewer)),
}))

/** Adds lines or takes one back: `Change`. Agents have `statement_entries_add` and `statement_entry_remove`. */
export const POST = route(
  {
    feature: "practice_bot",
    changes: true,
    body: isChange,
    // A file of 500 lines.
    mostBytes: 100_000,
  },
  ({ viewer, body }) => {
    const storage = storageOf(viewer)
    if ("remove" in body) return removeEntry(body.remove, storage)
    const read =
      "file" in body ? entriesOfFile(body.file) : { entries: [body.add] }
    return "problem" in read
      ? {
          ok: false,
          status: 400,
          refusal: { reason: "bad_request", error: read.problem },
        }
      : addEntries(read.entries, storage, Date.now())
  }
)
