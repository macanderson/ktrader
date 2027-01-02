/**
 * Sharing strategies with users (docs/shared-strategies.md): the super user's side and that of
 * everybody else. The pages do the same through `server/sharing`, so every way in has one check.
 */
import type { SharingAsked, SharedStartAsked } from "../../lib/sharing/api"
import {
  changeSharing,
  planSharing,
  readSharing,
  type SharingTools,
  whoWords,
} from "../sharing/owner"
import {
  planSharedStart,
  readShared,
  type SharedTools,
  startShared,
  stopShared,
} from "../sharing/member"

import { type Change, type Context, type Reader, yes } from "./handler"

const sharingTools = ({ viewer, tools }: Context): SharingTools => ({
  viewer,
  openDb: () => tools.openDb(),
  now: () => tools.now(),
  // As a page reads them: what is written down for users is in no answer from here.
  bots: async () => ({
    paper: { ...(await tools.bot("paper")), caller: "person" },
    real: { ...(await tools.bot("real")), caller: "person" },
  }),
})

const sharedTools = ({ viewer, tools }: Context): SharedTools => ({
  viewer,
  store: tools.store,
  now: () => tools.now(),
})

const readSharingFor: Reader<"strategy_sharing_read"> = async (
  { onlyShared },
  context
) => {
  const read = await readSharing(sharingTools(context))
  if (!read.ok) return read
  const { rows, users, problems } = read.value
  const isShared = ({ offer }: (typeof rows)[number]): boolean =>
    offer !== null && (offer.isForAll || offer.users.length > 0)
  return yes({
    users,
    // No score and no result: an agent reads those where sealed days are held back.
    strategies: rows
      .filter((row) => !onlyShared || isShared(row))
      .map(({ strategy, title, offer, usedBy }) => ({
        ...{ strategy, title },
        sharedWith: !offer
          ? "nobody"
          : offer.isForAll
            ? "all users"
            : offer.users,
        ...(offer && { name: offer.name, explanation: offer.explanation }),
        ...(usedBy.length > 0 && { usedBy }),
      })),
    problems,
  })
}

const askedOf = ({
  strategy,
  isForAll,
  users,
  name,
  explanation,
  seen,
}: SharingAsked): SharingAsked => ({
  ...{ strategy, isForAll, users, name, explanation, seen },
})

const strategyShare: Change<"strategy_share"> = {
  async prepare(input, context) {
    const planned = await planSharing(sharingTools(context), askedOf(input))
    if (!planned.ok) return planned
    const { name, explanation, versionId, losing } = planned.value
    return yes({
      summary: `Share "${name}" with ${whoWords(planned.value)}.`,
      details: [
        { label: "Strategy", value: versionId },
        { label: "Users read", value: explanation },
        ...losing.map((one) => ({
          label: "Loses it while trading it",
          value: one.name,
        })),
      ],
    })
  },
  run: (input, context) => changeSharing(sharingTools(context), askedOf(input)),
  next: ({ strategy }) =>
    `strategy_sharing_read with onlyShared: ${strategy} has to stand there with who may use it.`,
}

const listShared: Reader<"shared_strategies_list"> = async (_, context) => {
  const read = await readShared(sharedTools(context))
  if (!read.ok) return read
  const { strategies, bot, whyNotNow, realMoneyNeeds } = read.value
  return yes({
    strategies: strategies.map(({ id, name, explanation }) => ({
      ...{ id, name, explanation },
    })),
    ...{ bot, whyNotNow, realMoneyNeeds },
  })
}

const startOf = ({
  id,
  mostToLose,
}: Pick<SharedStartAsked, "id" | "mostToLose">): SharedStartAsked => ({
  ...{ id, mostToLose, money: "paper", confirms: false },
})

const sharedStart: Change<"shared_strategy_start"> = {
  async prepare(input, context) {
    const planned = await planSharedStart(sharedTools(context), startOf(input))
    return planned.ok
      ? yes({
          summary: `Start "${planned.value.shared.name}" with play money.`,
          details: [
            { label: "The most it may lose", value: `$${input.mostToLose}` },
          ],
        })
      : planned
  },
  run: (input, context) => startShared(sharedTools(context), startOf(input)),
  next: () =>
    "shared_strategies_list in a minute: bot.state has to be on. Tell the person that it can lose, and how to stop it.",
}

const sharedStop: Change<"shared_strategy_stop"> = {
  prepare: () =>
    Promise.resolve(yes({ summary: "Stop your bot.", details: [] })),
  run: (_, context) => stopShared(sharedTools(context)),
  next: () => "shared_strategies_list: bot.state has to be off.",
}

export const sharingReaders = {
  strategy_sharing_read: readSharingFor,
  shared_strategies_list: listShared,
}
export const sharingChanges = {
  strategy_share: strategyShare,
  shared_strategy_start: sharedStart,
  shared_strategy_stop: sharedStop,
}
