/**
 * Whether the shepherd is on, and what a wake may spend. One setting says both. It lives on
 * the server, where no capability reaches: an agent does not turn itself on or off (the
 * owner's word of 30 December 2026). Which model it asks is no part of it, and any agent can
 * change that (`agent_settings_save`): with one that does not answer, no wake ends well.
 */

export type ShepherdSwitch =
  | {
      isOn: true
      /** The most that one wake may spend on models, in dollars. */
      limitUsd: number
    }
  | {
      isOn: false
      /** How to switch it on, in words for the owner. */
      why: string
      /** Something is set that nobody can read: a mistake, and no choice. */
      isMistake: boolean
    }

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
  return limitUsd > 0 && Number.isFinite(limitUsd)
    ? { isOn: true, limitUsd }
    : {
        isOn: false,
        why: "The shepherd is switched off, because SHEPHERD_WAKE_LIMIT_USD is no number of dollars above 0. Write it like 2 or 0.50, and deploy again.",
        isMistake: true,
      }
}
