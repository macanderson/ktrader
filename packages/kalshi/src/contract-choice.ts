/**
 * Which contracts somebody wants to look at: one or several classes, assets and
 * kinds of the one list of series. The Bot, the Journal and the Strategies page
 * and what an agent reads all ask here, so the same choice means the same
 * contracts everywhere. Safe in the browser.
 *
 * Nothing chosen is everything. Two assets are the contracts of either, and an
 * asset with a kind are the contracts that are both.
 */
import { factsOf, OTHER, placeOf, SERIES_FACTS } from "./contract-kinds"
import type { Named, SeriesFacts } from "./contract-kinds"

/** What contracts are chosen by. It is also the name of the parameter in an address. */
export const FACETS = ["class", "asset", "kind"] as const
export type Facet = (typeof FACETS)[number]

/** The ids that are chosen of each. None of one is all of them. */
export type ContractChoice = Readonly<Record<Facet, readonly string[]>>

export const EVERY_CONTRACT: ContractChoice = { class: [], asset: [], kind: [] }

/** Whether the choice leaves nothing out. */
export const isEveryContract = (choice: ContractChoice): boolean =>
  FACETS.every((facet) => choice[facet].length === 0)

const fits = (
  choice: ContractChoice,
  facts: SeriesFacts,
  facet: Facet
): boolean =>
  choice[facet].length === 0 || choice[facet].includes(facts[facet].id)

/** Whether a series, an event or a market is among the chosen ones, read off its ticker. */
export const isChosen = (choice: ContractChoice, ticker: string): boolean =>
  FACETS.every((facet) => fits(choice, factsOf(ticker), facet))

/**
 * The tickers of the chosen series, for whoever asks a table that names the series of
 * every row: those of the list, and one that is not in it when it was chosen by its
 * own ticker. The class of all such series together cannot be told this way.
 */
export const seriesChosen = (choice: ContractChoice): string[] => [
  ...SERIES_FACTS.flatMap(({ series }) =>
    isChosen(choice, series) ? [series] : []
  ),
  ...choice.asset.filter(
    (id) =>
      !SERIES_FACTS.some(({ asset }) => asset.id === id) &&
      placeOf(id) === SERIES_FACTS.length &&
      isChosen(choice, id)
  ),
]

/** An id of the list, or the ticker of a series that is not in it. */
const ID = /^[A-Za-z0-9._-]{1,40}$/
/** More than anybody presses, and little enough for an address. */
const MOST_IDS = 40

/** The parameters of an address, or what an agent asks for: several ids stand in one text with commas, or in a list. */
export type ChoiceParams = Partial<
  Record<Facet, string | readonly string[] | null>
>

/** Every id that is asked for, once, whether it can be one or not. */
const asked = (params: ChoiceParams, facet: Facet): string[] => [
  ...new Set([params[facet] ?? []].flat().flatMap((one) => one.split(","))),
]

/** The choice that these parameters name. What cannot be an id is left out. */
export function choiceOf(params: ChoiceParams): ContractChoice {
  const read = (facet: Facet): string[] =>
    asked(params, facet)
      .filter((id) => ID.test(id))
      .sort()
      .slice(0, MOST_IDS)
  return { class: read("class"), asset: read("asset"), kind: read("kind") }
}

/** Every ticker of a series at Kalshi begins like this. */
const SERIES_TICKER = /^KX[A-Z0-9]{1,38}$/

/** Whether this is the ticker of a series without a row, which is its own asset. That of a series with one is no id. */
const isUnlisted = (id: string): boolean =>
  SERIES_TICKER.test(id) && factsOf(id).asset.id === id

/**
 * What is wrong with these parameters, in words that name the ids there are. Null
 * when each names something. For whoever answers a program: an id that nothing has would
 * read as "no trades there", and one that `choiceOf` drops as every contract.
 */
export function choiceProblem(params: ChoiceParams): string | null {
  for (const facet of FACETS) {
    const known = new Set(SERIES_FACTS.map((one) => one[facet].id))
    if (facet !== "asset") known.add(OTHER.id)
    const wrong = asked(params, facet).find(
      (id) =>
        id !== "" && !known.has(id) && !(facet === "asset" && isUnlisted(id))
    )
    if (wrong === undefined) continue
    // Every row of an answer names its series, and an address can be older than the row of its series.
    const listed = SERIES_FACTS.find(({ series }) => series === wrong)
    if (listed)
      return `"${wrong}" is a series and no ${facet}. Its contracts are those of asset "${listed.asset.id}" with kind "${listed.kind.id}".`
    return `There is no ${facet} "${wrong.slice(0, 40)}". These are: ${[...known].join(", ")}.${facet === "asset" ? " A series that is not in the list is chosen by its ticker." : ""}`
  }
  return null
}

/** The choice of an address. */
export const choiceIn = (search: URLSearchParams): ContractChoice =>
  choiceOf({
    class: search.getAll("class"),
    asset: search.getAll("asset"),
    kind: search.getAll("kind"),
  })

/** The same search with this choice in it. Everything else in it stays. */
export function searchWith(
  search: URLSearchParams,
  choice: ContractChoice
): URLSearchParams {
  const next = new URLSearchParams(search)
  for (const facet of FACETS)
    if (choice[facet].length === 0) next.delete(facet)
    else next.set(facet, choice[facet].join(","))
  return next
}

/** One text for one choice, to compare it and to keep what was read for it. Empty for everything. */
export const choiceKey = (choice: ContractChoice): string =>
  searchWith(new URLSearchParams(), choice).toString()

/** An id with its name. One that no contract has names itself. */
const namedOf = (facet: Facet, id: string): Named =>
  [...SERIES_FACTS.map((one) => one[facet]), OTHER].find(
    (named) => named.id === id
  ) ?? { id, name: id }

/** What can be chosen. */
export type ChoiceOptions = Readonly<Record<Facet, readonly Named[]>>

/**
 * What can be chosen among contracts of these series, in the order of the list. While
 * classes are chosen, only their assets and kinds are offered. What is chosen
 * already is always there, so that it can be taken back.
 *
 * @param tickers Tickers of series, events or markets, each as often as it comes.
 */
export function optionsAmong(
  tickers: Iterable<string>,
  choice: ContractChoice
): ChoiceOptions {
  const facts = [...new Set(Array.from(tickers, (one) => factsOf(one).series))]
    .sort((a, b) => placeOf(a) - placeOf(b) || (a < b ? -1 : 1))
    .map(factsOf)
  const offered = (facet: Facet): Named[] => {
    const among =
      facet === "class"
        ? facts
        : facts.filter((one) => fits(choice, one, "class"))
    const named = new Map(among.map((one) => [one[facet].id, one[facet]]))
    for (const id of choice[facet])
      if (!named.has(id)) named.set(id, namedOf(facet, id))
    return [...named.values()]
  }
  return {
    class: offered("class"),
    asset: offered("asset"),
    kind: offered("kind"),
  }
}

/**
 * The choice after one press: the id joins it, or leaves it when it was in. Assets and
 * kinds that no series of the chosen classes has go with their class, or the page
 * would stay empty for a reason that nobody sees.
 *
 * @param tickers What `optionsAmong` was asked about.
 */
export function pressed(
  choice: ContractChoice,
  facet: Facet,
  id: string,
  tickers: Iterable<string>
): ContractChoice {
  const ids = choice[facet].includes(id)
    ? choice[facet].filter((one) => one !== id)
    : [...choice[facet], id].sort()
  const next = { ...choice, [facet]: ids }
  if (facet !== "class" || ids.length === 0) return next
  const offered = optionsAmong(tickers, { class: ids, asset: [], kind: [] })
  const left = (of: "asset" | "kind"): string[] =>
    choice[of].filter((one) => offered[of].some((named) => named.id === one))
  return { class: ids, asset: left("asset"), kind: left("kind") }
}

/** "Euro and Gold, 15-minute up or down". Null when everything is chosen. */
export function choiceWords(choice: ContractChoice): string | null {
  const words = FACETS.flatMap((facet) => {
    const names = choice[facet].map((id) => namedOf(facet, id).name)
    const last = names.pop()
    if (last === undefined) return []
    return names.length === 0 ? last : `${names.join(", ")} and ${last}`
  })
  return words.length === 0 ? null : words.join(", ")
}
