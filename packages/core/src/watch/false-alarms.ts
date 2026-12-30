/**
 * The owner's one number for all signs of the watch: how many false alarms a year.
 *
 * Alarm rates add up, whatever the signs have in common. So the number is divided among
 * the detectors, and the sum stays at the number. It is about the alarm "faded". "In
 * doubt" is the same detector read ten times earlier (`DOUBT_TIMES_SHORTER`), so it
 * comes up to ten times as often by chance and sends a message only when the owner
 * wants that.
 *
 * The settings area of the web app (`lib/settings/registry.ts`) and the capability
 * `settings_save` write the two choices, and the watch job reads them. Safe in the browser.
 */

/** The names of the two settings in the account of the owner. Never rename one: saved choices would be lost. */
export const FALSE_ALARMS_KEY = "watchFalseAlarms"
export const TELLS_DOUBT_KEY = "watchTellsDoubt"

/** What can be chosen: false alarms a year, as the setting keeps them. */
export const FALSE_ALARM_CHOICES = ["0.5", "1", "2", "4", "12"] as const
export type FalseAlarmChoice = (typeof FALSE_ALARM_CHOICES)[number]
export const USUAL_FALSE_ALARMS: FalseAlarmChoice = "1"

export interface WatchChoice {
  /** Over all signs together. Above zero. */
  falseAlarmsAYear: number
  /** Whether a sign that gets into doubt sends a message too. */
  tellsDoubt: boolean
}

/** What the owner chose, from the settings as they are saved. What was never chosen, or cannot be read, has its default. */
export const watchChoiceOf = (
  saved: Readonly<Record<string, unknown>>
): WatchChoice => ({
  falseAlarmsAYear: Number(
    FALSE_ALARM_CHOICES.find((one) => one === saved[FALSE_ALARMS_KEY]) ??
      USUAL_FALSE_ALARMS
  ),
  tellsDoubt: saved[TELLS_DOUBT_KEY] === true,
})

/**
 * Once in how many years each detector may ring by mistake, so that all of them
 * together keep to the owner's number. For `runLengthFor` and `daySignRunLength`.
 *
 * @param detectors How many detectors the watch feeds, of every kind of sign.
 */
export const yearsForEach = (
  { falseAlarmsAYear }: Pick<WatchChoice, "falseAlarmsAYear">,
  detectors: number
): number => Math.max(1, detectors) / falseAlarmsAYear
