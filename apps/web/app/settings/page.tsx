import { redirect } from "next/navigation"

import { FIRST_PAGE, settingsPath } from "@/lib/settings/registry"

export default function SettingsIndex() {
  redirect(settingsPath(FIRST_PAGE))
}
