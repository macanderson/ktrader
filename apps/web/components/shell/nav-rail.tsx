"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

import { cn } from "@ktrader/ui/lib/utils"

import { BrandMark } from "@/components/shell/brand"
import { isCurrent, SECTIONS } from "@/components/shell/sections"
import { ThemeMenu } from "@/components/theme-switch"

const RAIL_ITEM =
  "relative flex h-13 w-full flex-col items-center justify-center gap-1 rounded-lg text-2xs font-medium text-muted-foreground transition-colors duration-150 hover:bg-muted hover:text-foreground pointer-coarse:h-14"

/** Desktop and tablet navigation. */
export function NavRail() {
  const pathname = usePathname()
  return (
    <nav
      aria-label="Pages"
      className="sticky top-0 hidden h-dvh w-19 shrink-0 flex-col gap-1 overflow-y-auto border-r px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-3 pl-[max(0.5rem,env(safe-area-inset-left))] md:flex"
    >
      <Link
        href="/"
        aria-label="ktrader, back to Now"
        className="mb-1 grid h-12 place-items-center rounded-lg"
      >
        <BrandMark />
      </Link>
      <ul className="grid gap-1">
        {SECTIONS.map(({ href, label, icon: Icon }) => {
          const current = isCurrent(href, pathname)
          return (
            <li key={href}>
              <Link
                href={href}
                aria-current={current ? "page" : undefined}
                className={cn(
                  RAIL_ITEM,
                  current &&
                    "bg-muted text-foreground before:absolute before:inset-y-3 before:-left-2 before:w-[3px] before:rounded-r-full before:bg-foreground"
                )}
              >
                <Icon aria-hidden="true" className="size-5" />
                {label}
              </Link>
            </li>
          )
        })}
      </ul>
      <ThemeMenu className={cn(RAIL_ITEM, "mt-auto")} />
    </nav>
  )
}
