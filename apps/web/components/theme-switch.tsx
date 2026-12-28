"use client"

import { MonitorIcon, MoonIcon, SunIcon } from "lucide-react"
import { useTheme } from "next-themes"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@ktrader/ui/components/dropdown-menu"
import { useMounted } from "@ktrader/ui/hooks/use-mounted"
import { Segmented } from "@ktrader/ui/kit/segmented"

const CHOICES = [
  { value: "system", label: "System", icon: MonitorIcon },
  { value: "light", label: "Light", icon: SunIcon },
  { value: "dark", label: "Dark", icon: MoonIcon },
] as const

type Choice = (typeof CHOICES)[number]["value"]

/** The saved choice is only known in the browser, so the prerendered page shows the default. */
function useThemeChoice() {
  const { theme, setTheme } = useTheme()
  const mounted = useMounted()
  const saved = CHOICES.find((choice) => choice.value === theme)
  return {
    choice: (mounted ? saved : undefined) ?? CHOICES[0],
    setChoice: (value: Choice) => setTheme(value),
  }
}

/** All three choices side by side, for places with room. */
export function ThemeChoice() {
  const { choice, setChoice } = useThemeChoice()
  return (
    <Segmented
      label="Theme"
      value={choice.value}
      onChange={setChoice}
      segments={CHOICES.map(({ value, label, icon: Icon }) => ({
        value,
        label: (
          <>
            <Icon aria-hidden="true" /> {label}
          </>
        ),
      }))}
    />
  )
}

/** The same choice behind one button, for the rail. */
export function ThemeMenu({ className }: { className?: string }) {
  const { choice, setChoice } = useThemeChoice()
  const Icon = choice.icon
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={className}
        aria-label={`Theme: ${choice.label}`}
      >
        <Icon aria-hidden="true" className="size-5" />
        <span aria-hidden="true">Theme</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="right" align="end">
        <DropdownMenuRadioGroup value={choice.value} onValueChange={setChoice}>
          {CHOICES.map(({ value, label, icon: ItemIcon }) => (
            <DropdownMenuRadioItem
              key={value}
              value={value}
              className="min-h-8 pointer-coarse:min-h-11"
            >
              <ItemIcon aria-hidden="true" />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
