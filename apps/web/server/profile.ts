import { getProfile, type Viewer } from "@ktrader/db"
import { readOwnProfile } from "@ktrader/db/tenant-users"

import { withOwnRows } from "./storage"

/** What the app calls whoever asks. Empty when nobody said. */
export async function profileOf(viewer: Viewer): Promise<{ name: string }> {
  if (viewer.role === "owner") return getProfile(viewer)
  const own = await withOwnRows(viewer, readOwnProfile)
  return { name: [own?.firstName, own?.lastName].filter(Boolean).join(" ") }
}
