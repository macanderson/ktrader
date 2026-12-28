import { SetupNotice } from "@ktrader/ui/kit/setup-notice"
import { connection } from "next/server"
import { Suspense } from "react"

import { missingSettings, type SettingId } from "@/lib/setup"

/** What this deployment is missing, looked up when the page is asked for and not when it was built. */
export async function SetupStatus({ only }: { only: readonly SettingId[] }) {
  await connection()
  return <SetupNotice missing={missingSettings(process.env, only)} />
}

/** The same for a page that is otherwise ready at once. The notice joins it a moment later. */
export function Setup({ only }: { only: readonly SettingId[] }) {
  return (
    <Suspense fallback={null}>
      <SetupStatus only={only} />
    </Suspense>
  )
}
