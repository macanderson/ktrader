"use client"

import {
  choiceIn,
  type ContractChoice,
  EVERY_CONTRACT,
  type Facet,
  FACETS,
  isEveryContract,
  optionsAmong,
  pressed,
  searchWith,
} from "@ktrader/kalshi/contract-choice"
import { Toggle } from "@ktrader/ui/components/toggle"
import { XIcon } from "lucide-react"
import { usePathname, useSearchParams } from "next/navigation"
import * as React from "react"

/** Which contracts the page is about. It stands in the address, so a reload and a link keep it. */
export function useContractChoice(): [
  ContractChoice,
  (choice: ContractChoice) => void,
] {
  const path = usePathname()
  const search = useSearchParams()
  const set = (choice: ContractChoice): void => {
    const query = searchWith(
      new URLSearchParams(window.location.search),
      choice
    )
      .toString()
      // `practice` has no value, and an address without one stays readable.
      .replace(/=(?=&|$)/g, "")
    window.history.replaceState(null, "", query ? `${path}?${query}` : path)
  }
  return [choiceIn(new URLSearchParams(search)), set]
}

const FACET_WORDS: Record<Facet, string> = {
  class: "Asset class",
  asset: "Asset",
  kind: "Contract type",
}

/**
 * Narrows a page to some asset classes, assets and kinds of contracts. Nothing pressed is
 * everything. Only what `tickers` has is offered, and a row with one choice is no choice.
 */
export function ContractChoiceBar({
  tickers,
  choice,
  onChange,
}: {
  /** Tickers of series, events or markets that the page shows something of. */
  tickers: readonly string[]
  choice: ContractChoice
  onChange: (choice: ContractChoice) => void
}) {
  const options = optionsAmong(tickers, choice)
  const facets = FACETS.filter(
    (facet) => options[facet].length > 1 || choice[facet].length > 0
  )
  if (facets.length === 0) return null
  return (
    // One line that scrolls sideways on a phone, so that the page begins above the fold.
    <div
      role="group"
      aria-label="Show only"
      className="-mx-4 flex items-center gap-1.5 overflow-x-auto px-4 py-1 [scrollbar-width:none] md:mx-0 md:flex-wrap md:px-0"
    >
      {facets.map((facet, at) => (
        <div
          key={facet}
          role="group"
          aria-label={FACET_WORDS[facet]}
          className="flex shrink-0 items-center gap-1.5"
        >
          {at > 0 && <span aria-hidden="true" className="mx-1 h-5 border-l" />}
          {options[facet].map(({ id, name }) => (
            <Toggle
              key={id}
              variant="outline"
              pressed={choice[facet].includes(id)}
              onPressedChange={() =>
                onChange(pressed(choice, facet, id, tickers))
              }
              className="rounded-full bg-card px-3 touch-target aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background"
            >
              {name}
            </Toggle>
          ))}
        </div>
      ))}
      {!isEveryContract(choice) && (
        <button
          type="button"
          onClick={() => onChange(EVERY_CONTRACT)}
          className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-2.5 text-sm text-muted-foreground touch-target hover:text-foreground"
        >
          <XIcon aria-hidden="true" className="size-4" />
          Show all
        </button>
      )}
    </div>
  )
}
