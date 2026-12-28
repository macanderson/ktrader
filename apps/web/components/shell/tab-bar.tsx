"use client"

import { EllipsisIcon } from "lucide-react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import * as React from "react"

import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@ktrader/ui/components/drawer"
import { cn } from "@ktrader/ui/lib/utils"

import {
  isCurrent,
  MORE_SECTIONS,
  TAB_SECTIONS,
} from "@/components/shell/sections"
import { ThemeChoice } from "@/components/theme-switch"

const TAB =
  "relative flex h-14 w-full flex-col items-center justify-center gap-1 text-2xs font-medium text-muted-foreground transition-colors duration-150"
const CURRENT_TAB =
  "text-foreground before:absolute before:top-0 before:left-1/2 before:h-1 before:w-7 before:-translate-x-1/2 before:-skew-x-[39deg] before:bg-foreground"

/** Phone navigation, in reach of the thumb. */
export function TabBar() {
  const pathname = usePathname()
  const [open, setOpen] = React.useState(false)
  // A page that was left stays mounted for a while. Its menu must not come back with it.
  React.useLayoutEffect(() => () => setOpen(false), [])
  return (
    <nav
      aria-label="Pages"
      className="fixed inset-x-0 bottom-0 z-40 border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <ul className="mx-auto grid max-w-lg grid-cols-5">
        {TAB_SECTIONS.map(({ href, label, icon: Icon }) => {
          const current = isCurrent(href, pathname)
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? "page" : undefined}
                className={cn(TAB, current && CURRENT_TAB)}
              >
                <Icon aria-hidden="true" className="size-6" />
                {label}
              </Link>
            </li>
          )
        })}
        <li>
          <Drawer open={open} onOpenChange={setOpen}>
            <DrawerTrigger
              className={cn(
                TAB,
                MORE_SECTIONS.some(({ href }) => isCurrent(href, pathname)) &&
                  CURRENT_TAB
              )}
            >
              <EllipsisIcon aria-hidden="true" className="size-6" />
              More
            </DrawerTrigger>
            <DrawerContent>
              <DrawerHeader>
                <DrawerTitle>More</DrawerTitle>
                <DrawerDescription className="sr-only">
                  The other pages and the theme
                </DrawerDescription>
              </DrawerHeader>
              <ul className="grid gap-1 px-4">
                {MORE_SECTIONS.map(({ href, label, icon: Icon }) => (
                  <li key={href}>
                    <Link
                      href={href}
                      aria-current={
                        isCurrent(href, pathname) ? "page" : undefined
                      }
                      onNavigate={() => setOpen(false)}
                      className="flex h-12 items-center gap-3 rounded-lg px-3 text-base font-medium text-soft aria-[current=page]:bg-primary aria-[current=page]:text-primary-foreground"
                    >
                      <Icon aria-hidden="true" className="size-5" />
                      {label}
                    </Link>
                  </li>
                ))}
              </ul>
              <div className="border-t p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                <ThemeChoice />
              </div>
            </DrawerContent>
          </Drawer>
        </li>
      </ul>
    </nav>
  )
}
