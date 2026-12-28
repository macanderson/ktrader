import { Account } from "@/components/shell/account"
import { AppShell } from "@/components/shell/app-shell"

/**
 * The pages of the app, inside its rail, status bar and tabs. The brackets
 * keep the folder out of the address: `(app)/levels` is still `/levels`. What
 * a page needs besides its route file stays in `app/levels` and the like.
 */
export default function AppLayout({ children }: LayoutProps<"/">) {
  return <AppShell account={<Account place="bar" />}>{children}</AppShell>
}
