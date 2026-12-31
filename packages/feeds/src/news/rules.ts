/**
 * How much a headline can matter, decided by one table of words.
 *
 * A headline belongs to every row whose words it contains, and the highest number
 * counts. A headline that fits no row is not for us. The numbers are a judgement,
 * not a measurement, and nothing here guesses whether news is good or bad for the price.
 */
import type { Impact, NewsTopic } from "@ktrader/core"

import { withoutBitcoinCash, words } from "./words"

export interface Rating {
  impact: Impact
  topics: NewsTopic[]
}

export interface Rule {
  topic: NewsTopic
  /** From a publisher. Never 3: by the time a story reaches us the price has moved. */
  press: Exclude<Impact, 3>
  /** From the office that made the news. */
  official: Impact
  /** The headline needs at least one word from every list. */
  all: readonly RegExp[]
}

const BITCOIN = words("bitcoin* | btc")
// Gemini and Bullish mean other things too, so only their status pages are watched.
const exchanges = `binance | bitfinex | bitget | bithumb | bitstamp | bybit | coinbase |
  crypto.com | deribit | hyperliquid | kraken | kucoin | okx | upbit`
const EXCHANGE = words(
  `kalshi | ${exchanges} | bitcoin exchange* | crypto exchange* | cryptocurrency exchange*`
)
const CRYPTO = words(
  `bitcoin* | btc | bch | crypto | cryptos | cryptocurrenc* | blockchain* | stablecoin* |
   defi | token* | onchain | on-chain | digital asset* | digital currenc* |
   digital financial technolog* | ${exchanges}`
)
const OTHER_COINS = words(
  `altcoin* | bch | cardano | doge* | eth | ether* | litecoin | memecoin* | nft* | ripple |
   sol | solana | xrp | zcash`
)

const FED = words(
  "fed | fomc | federal reserve | federal open market committee"
)
const FED_DECISION = words("fomc statement")
const EMERGENCY = words("emergency | unscheduled | swap line*")
const RATE = words(
  "rate | rates | borrowing costs | basis point* | point cut | point hike"
)
const RATE_MOVE = words(
  `cut* | hik* | rais* | lower* | slash* | hold* | held | keep* | kept | leav* |
   left | paus*`
)
const NEW_HEAD = words(
  `fires | fired | oust* | remov* | resign* | steps down | nominat* | nominee* |
   next fed chair* | new fed chair*`
)
const FED_TALK = words(
  "rate | rates | minutes | projections | balance sheet | inflation"
)
const INFLATION = words(
  `inflation | cpi | consumer prices | consumer price index | ppi | producer prices |
   pce | personal income and outlays`
)
const JOBS = words(
  "payroll* | jobs report | jobs data | job growth | unemployment | jobless claims"
)
const GROWTH = words("gdp | gross domestic product | recession")

const AUTHORITY = words(
  `sec | cftc | irs | fed | federal reserve | justice department | doj |
   treasury department | white house | executive order* | congress | parliament* |
   senate | senator* | lawmaker* | house bill | house vote* | regulator* | government* |
   court* | judge* | attorney general | central bank*`
)
const suing = "sue | sues | sued | lawsuit* | probe* | charged | fined"
const RULING = words(
  `${suing} | approv* | reject* | deny | denies | denied | ban | bans | banned |
   case | charges | settle* | fines | seiz* | sanction* | passes | passed | signs |
   signed | rule* | ruling | bill | act | law | veto* | order* | blocks | blocked |
   barred | injunction* | appeal*`
)
const STATE_DECISION = words(
  "bitcoin reserve | crypto reserve | legal tender | signs order | executive order*"
)
const COUNTRY = words(
  "china | beijing | india | japan | south korea | russia | european union | eu | uk"
)
const BAN = words(
  "ban | bans | banned | outlaw* | prohibit* | legali* | crackdown* | cracks down"
)
const ACCUSED = words(
  `${suing} | arrest* | guilty | indict* | fraud | launder* | convicted | penalty |
   crackdown*`
)
const EVENT_BETS = words(
  "kalshi | polymarket | prediction market* | event contract* | event-contract*"
)

const KALSHI = words("kalshi")
const STOP = words("halt* | suspend* | paus* | freez* | froze* | outage*")
const MONEY = words("withdraw* | deposit* | transfer* | trading | outage*")
const WITHDRAWALS = words("withdraw*")
const HACK = words(
  "hack* | exploit* | breach* | steal* | stole* | theft* | heist* | drain*"
)
const FAILURE = words(
  `bankrupt* | insolven* | chapter 11 | collaps* | failure* | rescue* | bailout* |
   winding down`
)
const DOLLAR_COIN = words("stablecoin* | tether | usdt | usdc")
const LOST_PEG = words("depeg* | de-peg* | peg | below $1 | below one dollar")
const LARGE_SUM =
  /\$\s?(?:\d{3}(?:\.\d+)?\s?(?:m|mn|million)|[\d.,]+\s?(?:b|bn|billion))\b/i
const BILLIONS = /\$\s?[\d.,]+\s?(?:b|bn|billion)\b/i

const OLD_COINS = words(
  "mt. gox | mt gox | silk road | seized | u.s. government | us government | dormant"
)
const HANDED_ON = words("move* | transfer* | sell* | sold | sent")
const FUND = words("etf*")
const FUND_FLOW = words(
  "inflow* | outflow* | flow* | redemption* | rebound* | exodus | bleed* | shed*"
)
const BUY_OR_SELL = words("buy* | bought | purchas* | sell* | sold")
const PRICE_MOVE = words(
  `above | below | climb* | crash* | declin* | drop* | fall* | fell | gain* |
   jump* | liquidation* | plunge* | rall* | record | rise* | rose | sank | sell-off* |
   selloff* | sink* | slid* | slip* | slump* | soar* | surge* | tank* | tumble*`
)
const LARGE_SALE = words("sells | sold | dumps | offloads | unloads")
const WIPED_OUT = words("eras* | liquidat* | sell-off* | selloff* | wip*")
const PANIC = words("bank run* | liquidity crisis | circuit breaker*")
const BANK = words("bank | banks | lender*")
const TAKEN_OVER = words("failed | seize* | takes over | shut by")
const DEPOSITORS = words("deposit* | backstop*")
const OPTIONS = words("options | expiry | expiration*")

const CHAIN_FAULT = words(
  `51% attack* | chain split* | network split* | software bug | critical bug |
   critical vulnerability | double spend* | double-spend* | hard fork* | reorg*`
)
const CHAIN_NEWS = words(
  "difficulty | fees | halving | hashrate | mempool | miner* | mining | quantum"
)

const POWERS = words(
  "china* | chinese | taiwan* | iran* | israel* | nato | north korea* | hormuz"
)
const WAR_OR_PEACE = words(
  `invasion | invad* | missile* | air strike* | airstrike* | strikes | attack* |
   nuclear | blockade* | military drill* | ceasefire* | cease-fire* | truce |
   peace deal* | peace talks | direct talks`
)
const TRADE = words(
  `tariff* | duties | imports of | trade war* | trade deal* | trade truce |
   trade barrier* | export control* | export curb*`
)
const TRADE_MOVE = words(
  `announc* | unveil* | impos* | slap* | rais* | doubl* | threaten* | paus* |
   delay* | cut* | escalat* | lift* | scrap* | suspend* | strikes down |
   struck down | agree* | reach* | sign* | retaliat* | hits back`
)
const US_DEBT = words(
  `government shutdown | government shuts down | debt ceiling | debt limit |
   credit rating | downgrad* us`
)

// prettier-ignore
export const RULES: readonly Rule[] = [
  // The Fed decides, acts outside its schedule, or hints.
  { topic: "rates",      press: 2, official: 3, all: [FED_DECISION] },
  { topic: "rates",      press: 2, official: 3, all: [FED, EMERGENCY] },
  { topic: "rates",      press: 2, official: 2, all: [FED, RATE, RATE_MOVE] },
  { topic: "rates",      press: 2, official: 2, all: [FED, NEW_HEAD] },
  { topic: "rates",      press: 1, official: 2, all: [FED, FED_TALK] },

  // The numbers come straight from the statistics offices. The press repeats them.
  { topic: "inflation",  press: 1, official: 2, all: [INFLATION] },
  { topic: "jobs",       press: 1, official: 2, all: [JOBS] },
  { topic: "market",     press: 1, official: 1, all: [GROWTH] },

  // Law and regulators.
  { topic: "regulation", press: 2, official: 3, all: [AUTHORITY, BITCOIN, RULING] },
  { topic: "regulation", press: 2, official: 2, all: [AUTHORITY, CRYPTO, RULING] },
  { topic: "regulation", press: 1, official: 1, all: [AUTHORITY, CRYPTO] },
  { topic: "regulation", press: 2, official: 3, all: [CRYPTO, STATE_DECISION] },
  { topic: "regulation", press: 2, official: 2, all: [COUNTRY, CRYPTO, BAN] },
  { topic: "regulation", press: 2, official: 2, all: [EXCHANGE, ACCUSED] },
  { topic: "regulation", press: 2, official: 2, all: [AUTHORITY, EVENT_BETS] },
  { topic: "regulation", press: 2, official: 2, all: [EVENT_BETS, RULING] },

  // Exchanges, thefts and dollar coins.
  { topic: "exchange",   press: 2, official: 3, all: [KALSHI, STOP] },
  { topic: "exchange",   press: 2, official: 3, all: [EXCHANGE, STOP, MONEY] },
  { topic: "exchange",   press: 2, official: 2, all: [CRYPTO, STOP, WITHDRAWALS] },
  { topic: "exchange",   press: 2, official: 3, all: [EXCHANGE, HACK] },
  { topic: "exchange",   press: 2, official: 3, all: [CRYPTO, HACK, LARGE_SUM] },
  { topic: "exchange",   press: 1, official: 1, all: [CRYPTO, HACK] },
  { topic: "exchange",   press: 2, official: 2, all: [CRYPTO, FAILURE] },
  { topic: "exchange",   press: 2, official: 3, all: [DOLLAR_COIN, LOST_PEG] },

  // Large holders, funds, and the price itself.
  { topic: "market",     press: 2, official: 2, all: [BITCOIN, OLD_COINS, HANDED_ON] },
  { topic: "market",     press: 2, official: 2, all: [BITCOIN, LARGE_SALE, BILLIONS] },
  { topic: "market",     press: 2, official: 2, all: [CRYPTO, WIPED_OUT, BILLIONS] },
  { topic: "market",     press: 2, official: 2, all: [BITCOIN, FUND, FUND_FLOW, BILLIONS] },
  { topic: "market",     press: 1, official: 1, all: [BITCOIN, FUND, FUND_FLOW] },
  { topic: "market",     press: 1, official: 1, all: [BITCOIN, BUY_OR_SELL] },
  { topic: "market",     press: 1, official: 1, all: [CRYPTO, PRICE_MOVE] },
  { topic: "market",     press: 2, official: 2, all: [PANIC] },
  { topic: "market",     press: 2, official: 2, all: [BANK, FAILURE] },
  { topic: "market",     press: 2, official: 2, all: [BANK, TAKEN_OVER] },
  { topic: "market",     press: 2, official: 2, all: [AUTHORITY, DEPOSITORS] },
  { topic: "options",    press: 1, official: 1, all: [CRYPTO, OPTIONS] },

  // The Bitcoin network.
  { topic: "network",    press: 2, official: 2, all: [BITCOIN, CHAIN_FAULT] },
  { topic: "network",    press: 1, official: 1, all: [BITCOIN, CHAIN_NEWS] },

  // World politics.
  { topic: "politics",   press: 2, official: 2, all: [POWERS, WAR_OR_PEACE] },
  { topic: "politics",   press: 2, official: 2, all: [TRADE, TRADE_MOVE] },
  { topic: "politics",   press: 1, official: 2, all: [TRADE] },
  { topic: "politics",   press: 2, official: 2, all: [US_DEBT] },
]

/**
 * Advice, advertising, look-backs and local statistics: never worth a line. A phrase
 * here hides the whole headline, so it must be one that real news does not use.
 */
const NOISE = words(
  `price prediction* | price analysis | technical analysis | here's why |
   here's what | what to know | explained | explainer | newsletter | giveaway* |
   presale* | biggest stories | year in review | hodler's digest | daily digest |
   weekly digest | recap | stock price | price today | gdp by county |
   gdp by state | product by county | product by state`
)
/** Noise only as the first words. Elsewhere they can be news: "state-sponsored hackers". */
const NOISE_AT_START = words(
  "how to | opinion | podcast | sponsored | the year in"
)

/** The press on something that has not happened, or may not have. */
const UNSURE = words(
  `could | might | would | may be | reportedly | rumor* | rumour* | consider* |
   weigh* | mull* | eyes | expected to | likely | analyst* | predicts | predicted |
   forecast* | odds | ahead of | await* | preview* | what to expect`
)

/** Null when a headline is not for us. An office's own name counts as part of its headlines. */
export function rate(title: string, from: "press" | "official"): Rating | null {
  const headline = withoutBitcoinCash(title.replaceAll("’", "'"))
  if (NOISE.test(headline) || headline.search(NOISE_AT_START) === 0) return null
  const rules = RULES.filter(({ all }) =>
    all.every((list) => list.test(headline))
  )
  if (rules.length === 0) return null
  const isMinor =
    from === "press" &&
    (UNSURE.test(headline) ||
      headline.endsWith("?") ||
      (OTHER_COINS.test(headline) && !BITCOIN.test(headline)))
  const impacts = rules.map((rule) => (isMinor ? 1 : rule[from]))
  return {
    impact: impacts.includes(3) ? 3 : impacts.includes(2) ? 2 : 1,
    topics: [...new Set(rules.map((rule) => rule.topic))],
  }
}
