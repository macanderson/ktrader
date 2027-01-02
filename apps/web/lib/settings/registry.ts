/**
 * Every setting there is, in one list. The sidebar, the addresses, the page
 * titles, the forms, the defaults, what is read from storage and what the
 * server accepts all come from here.
 *
 * To add a setting, add one entry to a section. To add a page, add one entry to
 * a domain. `docs/architecture.md`, "The settings area", has the steps.
 */
import type { FalseAlarmChoice } from "@ktrader/core/watch/false-alarms"
import {
  FALSE_ALARMS_KEY,
  TELLS_DOUBT_KEY,
  USUAL_FALSE_ALARMS,
} from "@ktrader/core/watch/false-alarms"
import type { Feature } from "@ktrader/db"
import type { LucideIcon } from "lucide-react"
import {
  BellIcon,
  CircleUserIcon,
  KeyRoundIcon,
  MessageSquareTextIcon,
  Share2Icon,
  SunMoonIcon,
  UsersIcon,
} from "lucide-react"

import type {
  ChoiceField,
  CustomField,
  Field,
  InfoField,
  SwitchField,
  ValueField,
} from "./fields"

export interface SettingsSection<F extends Field = Field> {
  readonly title: string
  readonly fields: readonly F[]
}

export interface SettingsPage<F extends Field = Field> {
  /** Its address: /settings/<slug>. The domain is not part of it, so a page can move to another one. */
  readonly slug: string
  readonly title: string
  readonly description: string
  readonly icon: LucideIcon
  readonly sections: readonly SettingsSection<F>[]
  /** What somebody has to be allowed to use to find the page at all. Left out when everybody may. */
  readonly needs?: Feature
}

/** One subject. Its name stands above its pages in the sidebar. */
export interface SettingsDomain<F extends Field = Field> {
  readonly id: string
  readonly title: string
  readonly pages: readonly SettingsPage<F>[]
}

const LISTED = [
  {
    id: "trading",
    title: "Trading",
    pages: [
      {
        slug: "alerts",
        title: "Alerts",
        description:
          "What ktrader does when a call, a scheduled event, big news or a result comes in, and when an edge fades.",
        icon: BellIcon,
        sections: [
          {
            title: "Ways to alert you",
            fields: [
              {
                type: "switch",
                key: "sound",
                label: "Sound",
                help: "Two short tones, rising for yes and falling for no. One tone for everything else.",
                default: false,
                scope: "device",
                needs: "live",
              },
              {
                type: "switch",
                key: "notifications",
                label: "Browser notifications",
                help: "Shown only while you look at another window or tab.",
                default: false,
                permission: "notifications",
                scope: "device",
                needs: "live",
              },
              {
                type: "switch",
                key: "backgroundAlerts",
                label: "Keep watching in the background",
                help: "Without it, alerts stop two minutes after ktrader goes out of sight. It uses more battery and data. It does nothing while sound and notifications are both off.",
                default: false,
                scope: "device",
                needs: "live",
              },
              {
                type: "switch",
                key: "botAlerts",
                label: "Bot buys",
                help: "A sound when the bot buys, also while the Bot page is out of sight, and a notification while you look elsewhere. The Bot page has to stay open.",
                default: false,
                scope: "device",
                needs: "live",
              },
            ],
          },
          {
            title: "When an edge fades",
            fields: [
              {
                type: "choice",
                key: FALSE_ALARMS_KEY,
                label: "False alarms",
                help: "The watch looks for signs that a bot has lost its edge, and mails you when it finds one. Some alarms come by chance. This is how many all signs together aim at. Those that follow the distance between our odds and Kalshi's price can give more. All follow your choice at once.",
                default: USUAL_FALSE_ALARMS,
                options: [
                  {
                    value: "every_two_years",
                    label: "One in two years",
                    detail:
                      "The fewest false alarms. A lost edge is noticed latest.",
                  },
                  {
                    value: "yearly",
                    label: "One a year",
                    detail: "Where the watch starts.",
                  },
                  {
                    value: "twice_a_year",
                    label: "Two a year",
                    detail: "A lost edge is noticed a little sooner.",
                  },
                  {
                    value: "every_three_months",
                    label: "Four a year",
                    detail:
                      "Sooner still. Aims at a false alarm every three months.",
                  },
                  {
                    value: "monthly",
                    label: "Twelve a year",
                    detail: "Soonest. Aims at a false alarm every month.",
                  },
                ] satisfies readonly {
                  value: FalseAlarmChoice
                  label: string
                  detail: string
                }[],
                scope: "account",
                needs: "system",
              },
              {
                type: "switch",
                key: TELLS_DOUBT_KEY,
                label: "Mail when a sign is in doubt",
                help: "A sign is in doubt before it gives an alarm. By chance that comes up to ten times as often as an alarm.",
                default: false,
                scope: "account",
                needs: "system",
              },
            ],
          },
          {
            title: "Test",
            fields: [
              {
                type: "custom",
                key: "alert-test",
                label: "Try an alert",
                help: "If you hear nothing, check the volume and whether this tab is muted.",
                control: "alert_test",
                needs: "live",
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "account",
    title: "Account",
    pages: [
      {
        slug: "profile",
        title: "Profile",
        description: "Who uses this ktrader.",
        icon: CircleUserIcon,
        sections: [
          {
            title: "You",
            fields: [
              {
                type: "info",
                key: "avatar",
                label: "Avatar",
                help: "Shown at the top of every page.",
                shows: "avatar",
                needs: null,
              },
              {
                type: "info",
                key: "name",
                label: "Name",
                help: "Shown in the menu at the top of every page.",
                shows: "name",
                needs: null,
              },
            ],
          },
          {
            title: "Signed in",
            fields: [
              {
                type: "custom",
                key: "sign-out-everywhere",
                label: "Every device",
                help: "Ends every session of yours, on this device too. Use it when you lost a phone or a computer, or signed in on somebody else's.",
                control: "sign_out_everywhere",
                needs: null,
              },
            ],
          },
        ],
      },
      {
        slug: "kalshi",
        title: "Kalshi",
        description: "Your own account at Kalshi.",
        icon: KeyRoundIcon,
        sections: [
          {
            title: "Your Kalshi key",
            fields: [
              {
                type: "custom",
                key: "kalshi-key",
                label: "Key",
                help: "A key is encrypted before it is saved.",
                control: "kalshi_key",
                needs: null,
              },
            ],
          },
        ],
      },
      {
        slug: "agent",
        title: "Agent",
        description:
          "Which models answer when you talk to ktrader and do its research, and the keys that pay for them.",
        icon: MessageSquareTextIcon,
        sections: [
          {
            title: "Keys and models",
            fields: [
              {
                type: "custom",
                key: "agent-keys",
                label: "Keys",
                help: "A key is encrypted before it is saved.",
                control: "agent_keys",
                needs: null,
              },
            ],
          },
        ],
      },
      {
        slug: "appearance",
        title: "Appearance",
        description: "How ktrader looks.",
        icon: SunMoonIcon,
        sections: [
          {
            title: "Display",
            fields: [
              {
                type: "custom",
                key: "theme",
                label: "Theme",
                help: "System follows the setting of your device.",
                control: "theme",
                needs: null,
              },
            ],
          },
        ],
      },
    ],
  },
  {
    id: "people",
    title: "People",
    pages: [
      {
        slug: "users",
        title: "Users",
        description:
          "Who may use this ktrader beside you. Each has an account of their own, and nobody sees what is in another's.",
        icon: UsersIcon,
        needs: "system",
        sections: [
          {
            title: "People you added",
            fields: [
              {
                type: "custom",
                key: "users",
                label: "Users",
                help: "Everybody signs in with a link that comes by mail.",
                control: "users",
                needs: "system",
              },
            ],
          },
          {
            title: "You",
            fields: [
              {
                type: "custom",
                key: "own-address",
                label: "Your email address",
                help: "With it you can sign in by mail too. The access key goes on working.",
                control: "own_address",
                needs: "system",
              },
            ],
          },
        ],
      },
      {
        slug: "sharing",
        title: "Sharing",
        description:
          "Which strategies other users can trade. Nothing is shared until you say so, and a new version of a shared strategy is not shared either.",
        icon: Share2Icon,
        needs: "system",
        sections: [
          {
            title: "Your strategies",
            fields: [
              {
                type: "custom",
                key: "sharing",
                label: "Shared strategies",
                help: "Who can trade each of your strategies.",
                control: "sharing",
                needs: "system",
              },
            ],
          },
        ],
      },
    ],
  },
] as const satisfies readonly SettingsDomain[]

type ListedField =
  (typeof LISTED)[number]["pages"][number]["sections"][number]["fields"][number]
type ListedValue = Extract<ListedField, { type: ValueField["type"] }>

/** The type of a setting's value, from its entry above. */
type ValueOf<F> = F extends {
  type: "choice"
  options: readonly { value: infer V }[]
}
  ? V
  : F extends { type: "switch" }
    ? boolean
    : never

/** The name of every setting that holds a value. */
export type SettingKey = ListedValue["key"]

/** Every choice somebody can make, by name. */
export type Settings = {
  [F in ListedValue as F["key"]]: ValueOf<F>
}

/** The names of the settings of one kind. */
type KeyOf<T extends ValueField["type"]> = Extract<
  ListedValue,
  { type: T }
>["key"]

/** A field that holds a value. Its key fits its kind: `settings[field.key]` of a switch is a boolean. */
export type SettingField =
  ChoiceField<KeyOf<"choice">> | SwitchField<KeyOf<"switch">>
export type SettingsField = SettingField | InfoField | CustomField

export const SETTINGS_DOMAINS: readonly SettingsDomain<SettingsField>[] = LISTED

export const SETTINGS_PAGES: readonly SettingsPage<SettingsField>[] =
  SETTINGS_DOMAINS.flatMap(({ pages }) => pages)

/** The subjects with the pages that everybody finds, or with those that take a feature. None is left empty. */
export const domainsFor = (
  who: "everybody" | "super_user"
): readonly SettingsDomain<SettingsField>[] =>
  SETTINGS_DOMAINS.map((domain) => ({
    ...domain,
    pages: domain.pages.filter(
      ({ needs }) => (needs === undefined) === (who === "everybody")
    ),
  })).filter(({ pages }) => pages.length > 0)

export const fieldsOf = ({
  sections,
}: SettingsPage<SettingsField>): readonly SettingsField[] =>
  sections.flatMap(({ fields }) => fields)

const holdsValue = (field: SettingsField): field is SettingField =>
  field.type !== "info" && field.type !== "custom"

/** The fields that hold a value, in the order of the pages. */
export const SETTING_FIELDS: readonly SettingField[] =
  SETTINGS_PAGES.flatMap(fieldsOf).filter(holdsValue)

export const findPage = (
  slug: string
): SettingsPage<SettingsField> | undefined =>
  SETTINGS_PAGES.find((page) => page.slug === slug)

/** Where the super user shares strategies. The page for users links to it. */
export const SHARING_PAGE = "sharing"

export const SETTINGS_PATH = "/settings"
export const settingsPath = (slug: string) =>
  `${SETTINGS_PATH}/${slug}` as const

/** Where "Settings" leads: the first page of the first domain. */
export const FIRST_PAGE = LISTED[0].pages[0].slug
