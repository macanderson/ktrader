/**
 * Whether the shepherd is on, what a wake may spend, and how often it does research. They live on
 * the server, where no capability reaches: an agent does not turn itself on or off (the
 * owner's word of 30 December 2026). Which model it asks is no part of it, and any agent can
 * change that (`agent_settings_save`): with one that does not answer, no wake ends well.
 */

export type ShepherdSwitch =
  | {
      isOn: true
      /** The most that one wake may spend on models, in dollars. */
      limitUsd: number
      /** Hours from one turn of research to the next. Null when it does none. */
      researchEveryHours: number | null
    }
  | {
      isOn: false
      /** How to switch it on, in words for the owner. */
      why: string
      /** Something is set that nobody can read: a mistake, and no choice. */
      isMistake: boolean
    }

/** Each divides a day, so that every day has the same turns. */
const RESEARCH_HOURS = ["1", "2", "3", "4", "6", "8", "12"]

export function shepherdSwitch(
  env: Readonly<Record<string, string | undefined>>
): ShepherdSwitch {
  const written = env.SHEPHERD_WAKE_LIMIT_USD?.trim()
  if (!written)
    return {
      isOn: false,
      why: "The shepherd is switched off. To switch it on, set SHEPHERD_WAKE_LIMIT_USD to the dollars that one wake may cost, and deploy again.",
      isMistake: false,
    }
  const limitUsd = Number(written)
  if (!(limitUsd > 0 && Number.isFinite(limitUsd)))
    return {
      isOn: false,
      why: "The shepherd is switched off, because SHEPHERD_WAKE_LIMIT_USD is no number of dollars above 0. Write it like 2 or 0.50, and deploy again.",
      isMistake: true,
    }
  const hours = env.SHEPHERD_RESEARCH_HOURS?.trim()
  if (!hours) return { isOn: true, limitUsd, researchEveryHours: null }
  return RESEARCH_HOURS.includes(hours)
    ? { isOn: true, limitUsd, researchEveryHours: Number(hours) }
    : {
        isOn: false,
        why: `The shepherd is switched off, because SHEPHERD_RESEARCH_HOURS is none of ${RESEARCH_HOURS.join(", ")}. Write one of them, or remove it for no research, and deploy again.`,
        isMistake: true,
      }
}
