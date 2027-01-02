"use client"

import { Button, buttonVariants } from "@ktrader/ui/components/button"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from "@ktrader/ui/components/sidebar"
import { useMounted } from "@ktrader/ui/hooks/use-mounted"
import { cn } from "@ktrader/ui/lib/utils"
import { ArrowLeftIcon, MenuIcon } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"

import { AccountSync } from "@/components/settings/account-sync"
import {
  SETTINGS_DOMAINS,
  settingsPath,
  SHARING_PAGE,
} from "@/lib/settings/registry"
import { accountHere, FIRST_ACCOUNT } from "@/lib/settings/who"

const LINK = "h-9 text-ui pointer-coarse:h-11"

/** On a desktop the list of settings is always there, whatever the primitive's own shortcut asks for. */
const stayOpen = (): void => undefined

/**
 * The frame of the settings: their list on the left, the chosen page beside it.
 * On a phone the list slides in from the button at the top. Everything in the
 * list comes from the registry.
 */
export function SettingsShell({
  account,
  children,
}: {
  /** The menu of whoever is using the app. */
  account: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <SidebarProvider
      open
      onOpenChange={stayOpen}
      className="[--sidebar-accent:var(--raised)] [--sidebar:var(--muted)]"
    >
      <AccountSync />
      <a
        href="#settings"
        className="sr-only z-50 rounded-lg bg-primary font-medium text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:px-4 focus:py-3"
      >
        Skip to the settings
      </a>
      <Sidebar variant="inset">
        <SettingsNav account={account} />
      </Sidebar>
      <SidebarInset className="min-w-0">
        <PhoneBar />
        <noscript>
          <p className="border-b bg-warn-wash px-4 py-1.5 text-xs md:px-10">
            <strong className="font-semibold">Settings need JavaScript.</strong>{" "}
            Turn it on in your browser, then load the page again.
          </p>
        </noscript>
        <div
          id="settings"
          tabIndex={-1}
          className="mx-auto w-full max-w-3xl flex-1 px-4 pt-6 pb-[max(2.5rem,env(safe-area-inset-bottom))] outline-none md:px-10 md:pt-10"
        >
          {children}
        </div>
      </SidebarInset>
    </SidebarProvider>
  )
}

/** The way back and the way to the other settings, for a screen without room for the list. */
function PhoneBar() {
  const { setOpenMobile } = useSidebar()
  return (
    <div className="sticky top-0 z-20 flex items-center justify-between border-b bg-background px-2 pt-[env(safe-area-inset-top)] md:hidden">
      <Link
        href="/"
        className={cn(buttonVariants({ variant: "ghost" }), "h-12")}
      >
        <ArrowLeftIcon aria-hidden="true" />
        Back to ktrader
      </Link>
      <Button
        variant="ghost"
        className="h-12"
        aria-haspopup="dialog"
        onClick={() => setOpenMobile(true)}
      >
        <MenuIcon aria-hidden="true" />
        All settings
      </Button>
    </div>
  )
}

function SettingsNav({ account }: { account: React.ReactNode }) {
  const pathname = usePathname()
  const { setOpenMobile } = useSidebar()
  const close = (): void => setOpenMobile(false)
  // Known in the browser only. The page itself asks the server who it is.
  const isSuperUser = useMounted() && accountHere() === FIRST_ACCOUNT
  return (
    <nav aria-label="Settings" className="flex min-h-0 flex-1 flex-col">
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              className={LINK}
              render={<Link href="/" onNavigate={close} />}
            >
              <ArrowLeftIcon aria-hidden="true" />
              Back to ktrader
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        {SETTINGS_DOMAINS.map(({ id, title, pages }) => (
          <SidebarGroup key={id}>
            <SidebarGroupLabel render={<h2 />}>{title}</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {pages.map(({ slug, title: name, icon: Icon }) => {
                  if (slug === SHARING_PAGE && !isSuperUser) return null
                  const href = settingsPath(slug)
                  const isCurrent = pathname === href
                  return (
                    <SidebarMenuItem key={slug}>
                      <SidebarMenuButton
                        className={LINK}
                        isActive={isCurrent}
                        render={
                          <Link
                            href={href}
                            aria-current={isCurrent ? "page" : undefined}
                            onNavigate={close}
                          />
                        }
                      >
                        <Icon aria-hidden="true" />
                        {name}
                      </SidebarMenuButton>
                    </SidebarMenuItem>
                  )
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter>{account}</SidebarFooter>
    </nav>
  )
}
