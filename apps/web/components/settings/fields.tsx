"use client"

/**
 * How each kind of field is drawn. `FIELD_RENDERERS` has one entry for every
 * kind in `lib/settings/fields.ts`; leaving one out does not compile.
 */
import { mostOnOneTrade } from "@ktrader/core/live/risk-profile"
import type { Profile } from "@ktrader/db"
import { Button } from "@ktrader/ui/components/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@ktrader/ui/components/input-group"
import { ChoiceCards } from "@ktrader/ui/kit/choice-cards"
import { Explain } from "@ktrader/ui/kit/explain"
import { Field, SwitchField } from "@ktrader/ui/kit/field"
import { dollars } from "@ktrader/ui/lib/format"
import { BellIcon, LockIcon, Volume2Icon } from "lucide-react"
import * as React from "react"

import { AgentProvider } from "@/components/settings/agent-provider"
import { UserAvatar } from "@/components/shell/user-avatar"
import { ThemeChoice } from "@/components/theme-switch"
import {
  playTestSound,
  showTestNotification,
  useNotificationAccess,
  useSettings,
} from "@/lib/live"
import { amountText, parseAmount } from "@/lib/settings/fields"
import type { CustomField, FieldType, InfoField } from "@/lib/settings/fields"
import type { SettingField, SettingsField } from "@/lib/settings/registry"
import { validSettings } from "@/lib/settings/values"

interface RendererProps<F extends SettingsField> {
  field: F
  /** The person's plan does not include it: shown, and not to be changed. */
  isLocked: boolean
  profile: Profile
}

type FieldOf<T extends FieldType> = Extract<SettingsField, { type: T }>

const FIELD_RENDERERS: {
  readonly [T in FieldType]: React.ComponentType<RendererProps<FieldOf<T>>>
} = {
  money: AmountInput,
  percent: AmountInput,
  choice: ChoiceInput,
  switch: SwitchInput,
  info: InfoRow,
  custom: CustomControl,
}

/** Any field, drawn by the renderer of its kind. */
export function SettingsFieldView(props: RendererProps<SettingsField>) {
  // The map ties each renderer to its kind. TypeScript cannot follow that through a lookup.
  const Renderer = FIELD_RENDERERS[props.field.type] as React.ComponentType<
    RendererProps<SettingsField>
  >
  return (
    <div className="grid gap-2">
      <Renderer {...props} />
      {props.isLocked && (
        <p className="flex items-center gap-1.5 text-xs font-medium">
          <LockIcon aria-hidden="true" className="size-3.5 shrink-0" />
          Your plan does not include this.
        </p>
      )}
    </div>
  )
}

/** One setting and how to change it. A value the registry does not allow changes nothing. */
function useSetting<F extends SettingField>(field: F) {
  const [settings, change] = useSettings()
  return [
    settings[field.key as F["key"]],
    (value: string | number | boolean) =>
      change(validSettings({ [field.key]: value })),
  ] as const
}

/** Counts when it is done: on Enter, or when the field is left. Half an amount never sizes anything. */
function AmountInput({
  field,
  isLocked,
}: RendererProps<FieldOf<"money"> | FieldOf<"percent">>) {
  const [value, change] = useSetting(field)
  const [typed, setTyped] = React.useState<string | null>(null)
  const [problem, setProblem] = React.useState<string | null>(null)

  function finish(): void {
    if (typed === null) return
    const parsed = parseAmount(field, typed)
    if ("problem" in parsed) return setProblem(parsed.problem)
    setTyped(null)
    setProblem(null)
    if (parsed.value !== value) change(parsed.value)
  }

  return (
    <Field label={field.label} hint={field.help} error={problem}>
      {(control) => (
        <InputGroup className="max-w-56 touch-target">
          {field.type === "money" && (
            <InputGroupAddon aria-hidden="true">$</InputGroupAddon>
          )}
          <InputGroupInput
            {...control}
            inputMode="decimal"
            autoComplete="off"
            enterKeyHint="done"
            disabled={isLocked}
            value={typed ?? amountText(field, value)}
            onChange={(event) => {
              setTyped(event.target.value)
              setProblem(null)
            }}
            onBlur={finish}
            onKeyDown={(event) => {
              if (event.key === "Enter") finish()
              if (event.key === "Escape") {
                setTyped(null)
                setProblem(null)
              }
            }}
            className="tabular-nums"
          />
          {field.type === "percent" && (
            <InputGroupAddon align="inline-end" aria-hidden="true">
              %
            </InputGroupAddon>
          )}
        </InputGroup>
      )}
    </Field>
  )
}

function ChoiceInput({ field, isLocked }: RendererProps<FieldOf<"choice">>) {
  const [value, change] = useSetting(field)
  return (
    <ChoiceCards<string>
      label={field.label}
      hint={field.help}
      choices={field.options}
      value={value}
      onChange={change}
      disabled={isLocked}
    />
  )
}

function SwitchInput(props: RendererProps<FieldOf<"switch">>) {
  return props.field.permission === "notifications" ? (
    <NotificationSwitch {...props} />
  ) : (
    <PlainSwitch {...props} />
  )
}

function PlainSwitch({ field, isLocked }: RendererProps<FieldOf<"switch">>) {
  const [isOn, change] = useSetting(field)
  return (
    <SwitchField
      label={field.label}
      hint={field.help}
      checked={isOn}
      onChange={change}
      disabled={isLocked}
    />
  )
}

/** The browser has the last word on notifications, so this says where that stands. */
function NotificationSwitch({
  field,
  isLocked,
}: RendererProps<FieldOf<"switch">>) {
  const [isOn, change] = useSetting(field)
  const access = useNotificationAccess()
  const obstacle =
    access === "unsupported"
      ? "This browser cannot show notifications."
      : access === "denied"
        ? `Your browser blocks notifications from ktrader. Allow them in the browser's settings for this site${isOn ? "." : ", then turn this on."}`
        : null
  return (
    <SwitchField
      label={field.label}
      hint={
        access === "default"
          ? `${field.help} Your browser asks for permission when you turn this on.`
          : field.help
      }
      fact={obstacle}
      // Off and blocked is no mistake. On and blocked is: alerts are expected and none can come.
      error={isOn ? obstacle : null}
      checked={isOn}
      onChange={change}
      // Turning it off always works. Turning it on would only be refused.
      disabled={isLocked || (obstacle !== null && !isOn)}
    />
  )
}

function Row({
  field,
  children,
}: {
  field: InfoField | CustomField
  children: React.ReactNode
}) {
  return (
    <div className="grid gap-1.5">
      <div className="flex items-center gap-1">
        <p className="text-ui font-medium text-soft">{field.label}</p>
        <Explain about={field.label}>{field.help}</Explain>
      </div>
      {children}
    </div>
  )
}

function InfoRow({ field, profile }: RendererProps<InfoField>) {
  return (
    <Row field={field}>
      <InfoValue shows={field.shows} profile={profile} />
    </Row>
  )
}

function InfoValue({
  shows,
  profile,
}: {
  shows: InfoField["shows"]
  profile: Profile
}) {
  switch (shows) {
    case "avatar":
      return (
        <div>
          <UserAvatar className="size-14" />
          <span className="sr-only">A white lightning bolt on black</span>
        </div>
      )
    case "name":
      return <p className="text-base font-medium">{profile.name}</p>
    case "most_at_risk":
      return <MostAtRisk />
  }
}

function MostAtRisk() {
  const [settings] = useSettings()
  return (
    <output className="text-xl display">
      {dollars(mostOnOneTrade(settings))}
    </output>
  )
}

function CustomControl({ field, isLocked }: RendererProps<CustomField>) {
  // A form of its own, with a label and a hint for each of its fields.
  if (field.control === "agent_provider") return <AgentProvider />
  return (
    <Row field={field}>
      {field.control === "theme" ? (
        <div className="w-fit">
          <ThemeChoice />
        </div>
      ) : (
        <AlertTest isLocked={isLocked} />
      )}
    </Row>
  )
}

function AlertTest({ isLocked }: { isLocked: boolean }) {
  const [{ notifications }] = useSettings()
  const access = useNotificationAccess()
  const [result, setResult] = React.useState("")
  const canShow = notifications && access === "granted"
  return (
    <>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          className="touch-target"
          disabled={isLocked}
          onClick={() => {
            setResult("")
            void playTestSound()
          }}
        >
          <Volume2Icon aria-hidden="true" />
          Play a sound
        </Button>
        <Button
          variant="outline"
          className="touch-target"
          disabled={isLocked || !canShow}
          onClick={() =>
            void showTestNotification().then((isShown) =>
              setResult(
                isShown
                  ? "Sent. If you do not see it, check the notification settings of your computer or phone."
                  : "The browser did not show it."
              )
            )
          }
        >
          <BellIcon aria-hidden="true" />
          Show a notification
        </Button>
      </div>
      <p role="status" className="text-xs empty:hidden">
        {canShow || access === "denied" || access === "unsupported"
          ? result
          : "Turn on browser notifications to try one of those."}
      </p>
    </>
  )
}
