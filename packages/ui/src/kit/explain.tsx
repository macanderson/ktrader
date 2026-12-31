"use client"

import { InfoIcon } from "lucide-react"

import { Button } from "@ktrader/ui/components/button"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@ktrader/ui/components/dialog"
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@ktrader/ui/components/popover"
import { cn } from "@ktrader/ui/lib/utils"

/**
 * What a name or a number means, behind an icon right beside it. A page shows numbers, states
 * and controls. Whatever explains them stands in here, so that somebody who knows it does not
 * read past it every day.
 *
 * It opens when the pointer rests on it, on a press and from the keyboard. With `isLong`, for
 * more than about three sentences, a press opens a window instead.
 *
 * What went wrong, what has to be done now and the notice of CFTC Rule 4.41 never go in here.
 * An icon cannot stand inside a button: put it beside the button.
 */
export function Explain({
  about,
  isLong = false,
  className,
  children,
}: {
  /** What it explains, as it is called on the page. */
  about: string
  isLong?: boolean
  className?: string
  children: React.ReactNode
}) {
  const icon = (
    <Button
      variant="ghost"
      size="icon-xs"
      aria-label={`About ${about}`}
      className={cn(
        // 44 px to press on a touch screen, and no more room on the page than the icon takes.
        "relative -my-1 text-muted-foreground pointer-coarse:after:absolute pointer-coarse:after:-inset-[11px]",
        className
      )}
    />
  )
  const mark = <InfoIcon aria-hidden="true" className="size-3.5" />
  const words = typeof children === "string" ? <p>{children}</p> : children
  if (isLong)
    return (
      <Dialog>
        <DialogTrigger render={icon}>{mark}</DialogTrigger>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="pr-8">{about}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3 text-pretty text-soft">{words}</div>
        </DialogContent>
      </Dialog>
    )
  return (
    <Popover>
      <PopoverTrigger openOnHover delay={150} closeDelay={100} render={icon}>
        {mark}
      </PopoverTrigger>
      <PopoverContent className="w-72 max-w-[calc(100vw-2rem)] gap-2 p-3 text-ui font-normal text-pretty text-soft">
        <PopoverTitle className="sr-only">{about}</PopoverTitle>
        {words}
      </PopoverContent>
    </Popover>
  )
}
