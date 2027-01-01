/**
 * The strategies of the store and their versions: registered, added, published and retired.
 * Nothing here reaches a bot. A version that is published can be chosen, and a bot gets it
 * only with `bot_assign_strategy`. `strategy-history.ts` reads them.
 */
import {
  addStrategyVersion,
  type Db,
  linkExperimentStrategy,
  NO_STRATEGY_STORE,
  publishStrategyVersion,
  registerStrategy,
  retireStrategy,
  type Viewer,
  withdrawStrategyVersion,
} from "@ktrader/db"

import type { Answer } from "../http"
import { noExperiment } from "./experiments-read"
import { agentOf, type Changes, no, yes } from "./handler"
import { at } from "./plain"
import { databaseChange } from "./rehearsal"

/** What every strategy of the store answers until migration 0017 is in the database. */
export const NO_STORE: Answer<never> = no(
  503,
  NO_STRATEGY_STORE,
  "The store of strategies is not in the database yet. It arrives with the next update of the backend."
)

export const noStrategy = (id: string): Answer<never> =>
  no(
    404,
    "no_strategy",
    `There is no strategy called "${id}" in the store. strategy_history_read {} shows every one, and strategy_register adds one.`
  )

export const noVersion = (id: string): Answer<never> =>
  no(
    404,
    "no_version",
    `There is no version "${id}" in the store. strategy_history_read {"id":"${id.replace(/@.*/, "")}"} shows the versions of its strategy.`
  )

/** Links an experiment to versions. The same link twice is one. */
export async function linkVersions(
  db: Db,
  viewer: Viewer,
  experimentId: string,
  links: readonly {
    versionId: string
    role: "tests" | "produced" | "argues_against"
  }[]
): Promise<Answer<null>> {
  for (const { versionId, role } of links) {
    const answer = await linkExperimentStrategy(db, viewer, {
      ...{ experimentId, versionId, role },
    })
    if (answer === NO_STRATEGY_STORE) return NO_STORE
    if (!answer.linked)
      return answer.problem === "no_version"
        ? noVersion(versionId)
        : noExperiment(experimentId)
  }
  return yes(null)
}

const day = (ts: number | null): string => (at(ts) ?? "").slice(0, 10)

export const strategyRecordChanges: Pick<
  Changes,
  | "strategy_register"
  | "strategy_version_add"
  | "strategy_version_publish"
  | "strategy_retire"
> = {
  strategy_register: databaseChange<"strategy_register">({
    summary: "Register a strategy in the store. It trades nowhere.",
    next: ({ id, contractTypeId }) =>
      `strategy_version_add {"strategyId":"${id}","name":"...","body":{"schemaVersion":1,"contractTypeId":"${contractTypeId}",...}} adds its first version.`,
    async work(db, input, { viewer, tools }) {
      const answer = await registerStrategy(db, viewer, input, tools.now())
      if (answer === NO_STRATEGY_STORE) return NO_STORE
      if (answer.registered)
        return yes(`Registered the strategy "${input.id}". It has no version.`)
      switch (answer.problem) {
        case "id_taken": {
          const { name, thesis, contractTypeId } = answer.strategy
          return name === input.name &&
            thesis === input.thesis &&
            contractTypeId === input.contractTypeId
            ? yes(
                `The strategy "${input.id}" is registered already, so nothing was changed.`
              )
            : no(
                409,
                "id_taken",
                `id: there is a strategy called "${input.id}" already: ${name}. If yours makes the same bet, add a version to it with strategy_version_add {"strategyId":"${input.id}"}. If not, choose another id.`
              )
        }
        case "no_experiment":
          return noExperiment(input.originExperimentId ?? "")
        case "bad_id":
          return no(
            400,
            "bad_id",
            "id: use lower case, with hyphens between the words, such as above-98."
          )
      }
    },
  }),

  strategy_version_add: databaseChange<"strategy_version_add">({
    summary: "Add a version to a strategy, not published yet.",
    next: ({ strategyId }) =>
      `strategy_version_publish {"versionId":"${strategyId}@n"} lets it be chosen, with the number from above.`,
    async work(db, input, context) {
      const { viewer } = context
      const { strategyId, body, name, note, parentVersionId } = input
      const answer = await addStrategyVersion(db, viewer, strategyId, {
        ...{ body, name, note, parentVersionId },
        by: agentOf(context).agentId,
      })
      if (answer === NO_STRATEGY_STORE) return NO_STORE
      if (!answer.added)
        switch (answer.problem) {
          case "no_strategy":
            return noStrategy(strategyId)
          case "no_parent":
            return noVersion(parentVersionId ?? "")
          case "bad_body":
            return no(
              400,
              "bad_body",
              `This body cannot trade, so no version was added. Correct each field and send all of it again:\n${answer.problems.map(({ field, message }) => `body${field === "" ? "" : `.${field}`}: ${message}`).join("\n")}`
            )
          case "same_body":
            if (answer.version.strategyId !== strategyId)
              return no(
                409,
                "same_body",
                `body: ${answer.version.id} trades exactly this already, and it belongs to another strategy. Use that version, or change the body.`
              )
        }
      const { id } = answer.version
      if (input.experimentId !== null) {
        const linked = await linkVersions(db, viewer, input.experimentId, [
          { versionId: id, role: "produced" },
        ])
        if (!linked.ok) return linked
      }
      return yes(
        answer.added
          ? `Added ${id}. It is not published.`
          : `${id} trades exactly this already, so no version was added.`
      )
    },
  }),

  strategy_version_publish: databaseChange<"strategy_version_publish">({
    summary: "Publish a version of a strategy. No bot changes with it.",
    next: () =>
      "No bot trades it by this. bot_assign_strategy is what gives a strategy to a bot.",
    async work(db, { versionId }, { viewer, tools }) {
      const answer = await publishStrategyVersion(
        db,
        viewer,
        versionId,
        tools.now()
      )
      if (answer === NO_STRATEGY_STORE) return NO_STORE
      if (answer.published)
        return yes(`Published ${versionId}. No bot was changed.`)
      return answer.problem === "no_version"
        ? noVersion(versionId)
        : yes(
            `${versionId} was published already, on ${day(answer.version.publishedTs)}. Nothing was changed.`
          )
    },
  }),

  strategy_retire: databaseChange<"strategy_retire">({
    summary:
      "Take a strategy or one version of it out of use. A bot that trades it goes on.",
    next: ({ id }) =>
      `strategy_history_read {"id":"${id.replace(/@.*/, "")}"} shows how it stands.`,
    async work(db, { id, why }, { viewer, tools }) {
      if (!id.includes("@")) {
        const answer = await retireStrategy(db, viewer, id, why, tools.now())
        if (answer === NO_STRATEGY_STORE) return NO_STORE
        if (answer.retired)
          return yes(`Retired the strategy "${id}". Its versions stay.`)
        return answer.problem === "no_strategy"
          ? noStrategy(id)
          : yes(
              `"${id}" was retired already, on ${day(answer.strategy.retiredTs)}. Nothing was changed, and the reason from then stays.`
            )
      }
      const answer = await withdrawStrategyVersion(db, viewer, id, tools.now())
      if (answer === NO_STRATEGY_STORE) return NO_STORE
      if (answer.withdrawn) return yes(`Withdrew ${id}.`)
      switch (answer.problem) {
        case "no_version":
          return noVersion(id)
        case "withdrawn_already":
          return yes(
            `${id} was withdrawn already, on ${day(answer.version.withdrawnTs)}. Nothing was changed.`
          )
        case "not_published":
          return no(
            409,
            "not_published",
            `id: ${id} is not published, so nobody can choose it and there is nothing to withdraw. To retire the whole strategy, send "id":"${answer.version.strategyId}".`
          )
      }
    },
  }),
}
