/**
 * The owner's one number for all signs of the watch: how many false alarms a year they
 * aim at.
 *
 * Alarm rates add up, whatever the signs have in common. So the number is divided among
 * the detectors: one half for the few gap signs, the other for all signs on results and
 * odds (`PARTS`). Those on results and odds keep their half, by the proof in
 * e-detector.ts. For the gap signs it only sets the line, and they can ring by mistake
 * more often than their half: a day is ranked among days that it cannot always change
 * places with (day-sign.ts). So no text may say that all signs together keep the number.
 *
 * It is about the alarm "faded". "In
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

/**
 * What can be chosen, as the setting keeps it, and at how many false alarms a year that aims.
 * Words and no numbers: a text such as "4" comes back from the database as the number 4.
 */
const A_YEAR = {
  every_two_years: 0.5,
  yearly: 1,
  twice_a_year: 2,
  every_three_months: 4,
  monthly: 12,
} as const
export type FalseAlarmChoice = keyof typeof A_YEAR
export const FALSE_ALARM_CHOICES = Object.keys(
  A_YEAR
) as readonly FalseAlarmChoice[]
export const USUAL_FALSE_ALARMS: FalseAlarmChoice = "yearly"

export interface WatchChoice {
  /** What all signs together aim at. Above zero. */
  falseAlarmsAYear: number
  /** Whether a sign that gets into doubt sends a message too. */
  tellsDoubt: boolean
}

/** What the owner chose, from the settings as they are saved. What was never chosen, or cannot be read, has its default. */
export const watchChoiceOf = (
  saved: Readonly<Record<string, unknown>>
): WatchChoice => ({
  falseAlarmsAYear:
    A_YEAR[
      FALSE_ALARM_CHOICES.find((one) => one === saved[FALSE_ALARMS_KEY]) ??
        USUAL_FALSE_ALARMS
    ],
  tellsDoubt: saved[TELLS_DOUBT_KEY] === true,
})

/** `gaps`: the gap signs (`gap-sign.ts`). `results`: the signs on results and on odds (`result-sign.ts`). */
export type SignKind = "gaps" | "results"

/**
 * The part of the owner's number that each kind of sign gets. Together 1 at most.
 *
 * Not one even part for each detector: the gap signs are the only ones that see a fade
 * early, they are few, and a bot with many strategies would make them wait longest. A
 * detector on results loses little by it, because its wait grows with the logarithm of
 * its run length. The parts are fixed, so what a bot trades never moves a gap sign.
 */
const PARTS: Readonly<Record<SignKind, number>> = { gaps: 0.5, results: 0.5 }

/**
 * Once in how many years each detector of a kind may ring by mistake, so that the
 * numbers of all of them add up to the owner's. For `runLengthFor` and `daySignRunLength`.
 *
 * @param detectors How many detectors of this kind the watch feeds.
 */
export const yearsForEach = (
  { falseAlarmsAYear }: Pick<WatchChoice, "falseAlarmsAYear">,
  kind: SignKind,
  detectors: number
): number => Math.max(1, detectors) / (falseAlarmsAYear * PARTS[kind])
