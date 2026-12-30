/** Where the log of what agents changed is kept: one document for each account in file storage. */
import {
  type Approval,
  type Approvals,
  parseApprovals,
} from "@ktrader/capabilities/approval"
import type { DocumentStore, Viewer } from "@ktrader/db"
import { jsonDocument, updateDocument } from "@ktrader/db/documents"

const nameOf = ({ userId }: Viewer): string => `agent/${userId}/approvals.json`
const documentOf = (viewer: Viewer) =>
  jsonDocument(nameOf(viewer), parseApprovals)

const damaged = (viewer: Viewer): Error =>
  new Error(
    `The list of changes cannot be read. Repair ${nameOf(viewer)} in file storage, or move it away.`
  )

/** Rejects when the store does not answer or the list is damaged: then no change can be written down, and none is made. */
export async function readApprovals(
  store: DocumentStore,
  viewer: Viewer
): Promise<Approvals> {
  const { value, etag } = await documentOf(viewer).load(store)
  if (value === null && etag !== null) throw damaged(viewer)
  return value ?? []
}

/** `change` may run more than once. It answers null to leave the list as it is. */
export const changeApprovals = (
  store: DocumentStore,
  viewer: Viewer,
  change: (approvals: Approvals) => Approvals | null
): Promise<void> =>
  updateDocument(store, documentOf(viewer), (saved, isDamaged) => {
    if (isDamaged) throw damaged(viewer)
    return change(saved ?? [])
  })

export const approvalWith = (
  approvals: Approvals,
  id: string
): Approval | null => approvals.find((one) => one.id === id) ?? null
