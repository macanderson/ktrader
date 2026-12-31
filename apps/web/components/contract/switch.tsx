"use client"

import { SERIES_FACTS, type SeriesFacts } from "@ktrader/kalshi/contract-kinds"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@ktrader/ui/components/dropdown-menu"
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react"
import Link from "next/link"
import * as React from "react"

import { byClass, contractPath } from "@/app/trading/contracts"

const CLASSES = byClass(SERIES_FACTS, (facts) => facts)

/** The name of the contract type that the page is about. A press leads to any other one. */
export function ContractSwitch({ facts }: { facts: SeriesFacts }) {
  const [isOpen, setOpen] = React.useState(false)
  // A page that was left stays in the document, hidden. Its menu must not be open when it comes back.
  React.useLayoutEffect(() => () => setOpen(false), [])
  const isListed = facts.asset.id !== facts.series
  return (
    <DropdownMenu open={isOpen} onOpenChange={setOpen}>
      <DropdownMenuTrigger className="-mx-2 flex max-w-full items-center gap-3 rounded-lg px-2 py-1 text-left hover:bg-muted aria-expanded:bg-muted">
        <span className="min-w-0">
          <span className="block text-2xl headline leading-tight md:text-3xl">
            {facts.asset.name}
          </span>
          {isListed && (
            <span className="block text-ui text-muted-foreground">
              {facts.kind.name}
            </span>
          )}
        </span>
        <ChevronsUpDownIcon
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
        <span className="sr-only">Show another contract type</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-72">
        {CLASSES.map(({ of, members }) => (
          <DropdownMenuGroup key={of.id}>
            <DropdownMenuLabel>{of.name}</DropdownMenuLabel>
            {members.map((one) => (
              <DropdownMenuItem
                key={one.series}
                className="min-h-9 gap-2 pointer-coarse:min-h-11"
                render={
                  <Link
                    href={contractPath(one)}
                    aria-current={
                      one.series === facts.series ? "page" : undefined
                    }
                  />
                }
              >
                <span className="font-medium">{one.asset.name}</span>
                <span className="min-w-0 truncate text-muted-foreground">
                  {one.kind.name}
                </span>
                {one.series === facts.series && (
                  <CheckIcon aria-hidden="true" className="ml-auto" />
                )}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
