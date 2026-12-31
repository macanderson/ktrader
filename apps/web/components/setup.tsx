import { SetupNotice } from "@ktrader/ui/kit/setup-notice"
import { connection } from "next/server"
import { Suspense } from "react"

import type { SettingId } from "@/lib/setup"
import { pageReading } from "@/server/pages/ask"

/**
 * What this deployment, or the backend of this frontend, is missing, looked up when the page is asked for and
 * not when it was built. For the owner only, as everything on a page is.
 */
export async function SetupStatus({ only }: { only: readonly SettingId[] }) {
  await connection()
  const read = await pageReading("missing", only)
  return read.ok && <SetupNotice missing={read.value} />
}

/** The same for a page that is otherwise ready at once. The notice joins it a moment later. */
export function Setup({ only }: { only: readonly SettingId[] }) {
  return (
    <Suspense fallback={null}>
      <SetupStatus only={only} />
    </Suspense>
  )
}
