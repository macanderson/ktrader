import type { Metadata } from "next"
import { connection } from "next/server"
import { Suspense } from "react"

import { SettingsLinks, SettingsShell } from "@/components/settings/shell"
import { Account } from "@/components/shell/account"
import { pageReading } from "@/server/pages/ask"

export const metadata: Metadata = {
  title: { default: "Settings", template: "%s · Settings · ktrader" },
}

/** A screen of its own: a sidebar with the settings, and nothing of the app around it. */
export default function SettingsLayout({ children }: LayoutProps<"/settings">) {
  return (
    <SettingsShell
      account={<Account place="sidebar" />}
      more={
        <Suspense>
          <SuperUserLinks />
        </Suspense>
      }
    >
      {children}
    </SettingsShell>
  )
}

/** The pages of the super user. Nobody else finds them, and the server refuses whoever asks for one all the same. */
async function SuperUserLinks() {
  await connection()
  const read = await pageReading("account", null)
  return read.ok && read.value.isSuperUser === true ? (
    <SettingsLinks who="super_user" />
  ) : null
}
