"use client"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@ktrader/ui/components/dropdown-menu"
import { cn } from "@ktrader/ui/lib/utils"
import { ChevronsUpDownIcon, LogOutIcon, SettingsIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { UserAvatar } from "@/components/shell/user-avatar"
import { SIGN_OUT_PATH } from "@/lib/owner/gate"
import { FIRST_PAGE, settingsPath } from "@/lib/settings/registry"

const ITEM = "min-h-9 gap-2 px-2 pointer-coarse:min-h-11"

/** Who is using the app, and what they can do about it. */
export function UserMenu({
  name,
  canSignOut,
  place,
}: {
  name: string
  /** Only a locked deployment has a way out: without a lock nobody signed in. */
  canSignOut: boolean
  /** At the end of the status bar, or at the foot of the settings' sidebar. */
  place: "bar" | "sidebar"
}) {
  const [isOpen, setOpen] = React.useState(false)
  const signOut = React.useRef<HTMLFormElement>(null)
  // A page that was left stays in the document, hidden. Its menu must not be open when it comes back.
  React.useLayoutEffect(() => () => setOpen(false), [])
  const inSidebar = place === "sidebar"
  return (
    <>
      <DropdownMenu open={isOpen} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          aria-label={`${name}, account menu`}
          className={cn(
            "flex shrink-0 items-center gap-2 rounded-lg text-ui font-medium transition-colors duration-150 touch-target hover:bg-muted aria-expanded:bg-muted",
            inSidebar
              ? "w-full p-2 text-left hover:bg-sidebar-accent aria-expanded:bg-sidebar-accent"
              : "-mr-2 h-9 justify-center px-2"
          )}
        >
          <UserAvatar />
          <span
            className={cn(
              "truncate",
              inSidebar ? "min-w-0 flex-1" : "max-md:hidden"
            )}
          >
            {name}
          </span>
          {inSidebar && (
            <ChevronsUpDownIcon
              aria-hidden="true"
              className="size-4 text-muted-foreground"
            />
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side={inSidebar ? "top" : "bottom"}
          align={inSidebar ? "start" : "end"}
          className="w-56"
        >
          <div className="flex items-center gap-2 px-2 py-1.5">
            <UserAvatar />
            <span className="truncate text-sm font-medium">{name}</span>
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className={ITEM}
            render={<Link href={settingsPath(FIRST_PAGE)} />}
          >
            <SettingsIcon aria-hidden="true" />
            Settings
          </DropdownMenuItem>
          {canSignOut && (
            <DropdownMenuItem
              className={ITEM}
              onClick={() => signOut.current?.requestSubmit()}
            >
              <LogOutIcon aria-hidden="true" />
              Sign out
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {/* A real form, so that the browser loads the sign-in page anew and nothing of this one stays. */}
      {canSignOut && (
        <form ref={signOut} method="post" action={SIGN_OUT_PATH} hidden />
      )}
    </>
  )
}
