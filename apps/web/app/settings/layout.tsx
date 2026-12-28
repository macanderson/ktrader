import type { Metadata } from "next"

import { SettingsShell } from "@/components/settings/shell"
import { Account } from "@/components/shell/account"

export const metadata: Metadata = {
  title: { default: "Settings", template: "%s · Settings · ktrader" },
}

/** A screen of its own: a sidebar with the settings, and nothing of the app around it. */
export default function SettingsLayout({ children }: LayoutProps<"/settings">) {
  return (
    <SettingsShell account={<Account place="sidebar" />}>
      {children}
    </SettingsShell>
  )
}
