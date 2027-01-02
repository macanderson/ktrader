/**
 * Every rule that exists keeps what it is called, its body, the engine it needs, its words
 * and its orders. The rows were taken before a field was added to rules. A row that fails
 * says that the code changed an old rule: mend the code, never the row.
 */
import { describe, expect, it } from "vitest"

import { ruleChecksum } from "../bot"
import type { Entry, Rule } from "../rule"
import { ruleWith } from "../sim/testing"
import { toBody } from "../strategy/body"
import { contentHash } from "../strategy/canonical"
import { STRATEGY_VERSIONS } from "../strategy/catalog"
import { engineNeeded } from "../strategy/version"
import { SAMPLE_RULES } from "../testing/sample-rules"
import { ruleInWords } from "./describe"
import { hashOf } from "./hash"
import { parseRule, ruleHash } from "./schema"
import { backtestHash, tradeHash } from "./trade-hash"

const edge = (more: Partial<Extract<Entry, { kind: "edge" }>> = {}): Entry => ({
  kind: "edge",
  minEdge: 1,
  odds: "model",
  ...more,
})
const take = { kind: "take", maxSlippage: 1 } as const
const wait = {
  kind: "wait",
  offset: 0,
  cancelAfter: 60,
  cancelOnMove: 5,
} as const
const seconds = { seconds: 60, stance: "follow" } as const
const kelly = { kind: "kelly", fraction: 0.5 } as const
const pace = { perMinute: 20, entries: "change", exits: "change" } as const

/** A rule of every kind of entry, order, size, market and of every field that came later. */
const MADE: Record<string, Rule> = {
  "edge-model": ruleWith({ entry: edge(), order: take }),
  "edge-blended": ruleWith({ entry: edge({ odds: "blended" }), order: take }),
  "edge-nightly": ruleWith({
    entry: edge({ numbers: "nightly" }),
    order: take,
  }),
  "edge-package": ruleWith({
    entry: edge({ numbers: "package", modelVersion: "sample-1" }),
    order: take,
  }),
  "edge-max": ruleWith({ entry: edge({ maxEdge: 3 }), order: take }),
  "edge-up-to": ruleWith({
    entry: edge(),
    order: { ...take, maxSlippage: 0, upTo: "edge" },
  }),
  "edge-minute": ruleWith({
    entry: edge({ waitsForMinute: true }),
    order: { ...take, bidFirst: 20, bidAt: "below_offer" },
    every: 60,
    maxEntries: 5,
  }),
  "edge-pace": ruleWith({ entry: edge(), order: wait, pace }),
  "edge-stop-line": ruleWith({
    entry: edge(),
    order: take,
    filters: { price: { min: 80, max: 99 } },
    exit: { stopLine: 65 },
  }),
  "edge-reversal": ruleWith({
    entry: edge(),
    order: take,
    exit: { onReversal: true, target: 5, beforeClose: 30 },
    filters: { secondsLeft: { min: 60, max: 900 } },
  }),
  "kelly-edge": ruleWith({
    entry: edge(),
    order: take,
    size: { ...kelly, bankroll: 100, cap: 5 },
  }),
  "kelly-old": ruleWith({ order: take, size: { ...kelly, maxDollars: 10 } }),
  dollars: ruleWith({ order: take, size: { kind: "dollars", dollars: 5 } }),
  "price-move": ruleWith({
    entry: { kind: "price_move", move: 5, ...seconds },
  }),
  "bitcoin-move": ruleWith({
    entry: { kind: "bitcoin_move", bps: 5, ...seconds },
    order: wait,
  }),
  leader: ruleWith({ entry: { kind: "leader", pick: "leader" } }),
  "last-window": ruleWith({
    entry: { kind: "last_window", sd: 1, stance: "fade" },
  }),
  "big-orders": ruleWith({
    entry: { kind: "big_orders", dollars: 1_000, ...seconds },
  }),
  quotes: ruleWith({ entry: { kind: "always", side: "both" }, order: wait }),
  above: ruleWith({ market: "above", entry: edge(), order: take }),
  range: ruleWith({ market: "range", entry: edge(), order: take }),
  ladder: ruleWith({
    market: "ladder",
    entry: edge(),
    order: take,
    every: 60,
    maxEntries: 5,
    filters: { secondsLeft: { min: 60, max: 900 } },
  }),
}

const RULES: Record<string, Rule> = {
  ...Object.fromEntries(STRATEGY_VERSIONS.map(({ id, rule }) => [id, rule])),
  ...Object.fromEntries(SAMPLE_RULES.map(({ id, rule }) => [id, rule])),
  ...MADE,
}

/** What the code says of a rule, on one line. */
const row = (rule: Rule): string => {
  const body = toBody(rule, "sample-btc-15m")
  return [
    engineNeeded(rule),
    ruleHash(rule),
    tradeHash(rule),
    backtestHash(rule),
    contentHash(body).slice(0, 16),
    hashOf(ruleInWords(rule)),
    // The orders that it sends in 240 made-up moments.
    ruleChecksum(rule),
  ].join(" ")
}

const BEFORE: Record<string, string> = {
  "learned-odds@1":
    "1 147779a4446438 136cba47764361 136cba47764361 40c85c625c6be408 1c1a8af953289b r1-1b6d588ca912fe0f84f8644cd82d",
  "learned-odds@2":
    "1 19b4794c9c6cf1 1a3cb4684b35d8 1a3cb4684b35d8 582d1a3b6149b339 1efaaa456ccef2 r1-0847eec978deb71d3b1611a67156",
  "learned-odds@3":
    "1 01bb4151b09d9c 1098d4eab90e0e 1098d4eab90e0e 71a90f61cffe429b 1f72b874f1099d r1-1283cd2029a5481415563c7d9019",
  "learned-odds@4":
    "1 1968709f900ecc 195d244057b2d3 195d244057b2d3 b6253faa149806e3 1ea601f5914bc9 r1-0777cd13f675da1e3104c1d205a5",
  "learned-odds@5":
    "1 0cf4b396187d41 089556cbb8597b 089556cbb8597b 8ce1bb3ab09ca061 1a4e73688bfc70 r1-0b68526461b4561c1ede7fa41766",
  "learned-odds@6":
    "3 0aa03911c0a668 0d088c3d6cab10 0d088c3d6cab10 be1272c4812f2ce2 0fdbe1c1f4db5a r1-09bc87e719c939071ba47b216552",
  "learned-odds@7":
    "1 1bacc4710f60fe 0fd16a39d552b7 0fd16a39d552b7 8c4aafcbc5828722 049804f119ce3e r1-1bb78ae85396e90035900f35afc5",
  "learned-odds@8":
    "1 0170ee80e8afe2 19adafd52e263f 19adafd52e263f f0e7413bc3a2bfe9 1a74b951dfd006 r1-031fc2453d872201ee1eee06d93c",
  "learned-odds@9":
    "3 1ab44727d810c1 176547645f2d4c 176547645f2d4c 5b23fa9a6918c1cf 132c631a22ef80 r1-09f577e74c390e1265a507ab31ae",
  "learned-odds@10":
    "5 0830279ea0f3ca 0d836cdc05c5dd 0d836cdc05c5dd a97609bfb859a60a 1d373d3ff17d36 r1-11860ca5926ef11b83518c5f69ac",
  "learned-odds@11":
    "5 1986f4a8c7c49a 040dc02dca8b37 040dc02dca8b37 92fc41fc45094a21 19d38356ae8554 r1-0984fd370b2cec0cbc4bb36fa077",
  "learned-odds@12":
    "7 153b048324cc28 134142a7c5c6e2 134142a7c5c6e2 ce58a9b053ea9b3b 09d453a2612ddb r1-1a438066f8c56b04adb3f656fa23",
  "learned-odds@13":
    "7 11845d7c8a1443 0b80516662ee02 0b80516662ee02 dd5f39a8831f8226 0db36cbf7e4e31 r1-09fd07469146b31163bfa1810b5f",
  "learned-odds@14":
    "8 0c9a523230d0a1 0040b09862a36b 134142a7c5c6e2 ada32f226120117a 199f3de26cf7e6 r1-015874024aed25057e90fe01022a",
  "patient-favorite@1":
    "1 097616c58447a9 01fd4ce4cc1aa2 01fd4ce4cc1aa2 6dfa72f1963a2b60 1dfac56ef28f6a r1-08edf12cac8474089108ecd39002",
  "late-favorite@1":
    "1 0a5009c01ae01c 0a5009c01ae01c 0a5009c01ae01c b810b1f96bced3f7 0d952e65f54c41 r1-0e391680a74b6804e45949f76a50",
  "first-to-30@1":
    "1 15da7e42c6ac8c 15da7e42c6ac8c 15da7e42c6ac8c b660224b2cbb3bd5 037eea054e2be5 r1-16e48b6300aacd1df10430bc0805",
  "snap-back@1":
    "1 0b16cf98b3b1ed 0b16cf98b3b1ed 0b16cf98b3b1ed 7b1c86985025bba7 06a19ece8e707c r1-1ac2575be53b231f7cfc5e94799b",
  "follow-bitcoin@1":
    "1 1e448a4230f753 1e448a4230f753 1e448a4230f753 cce281a5848305c2 1380c9d13d957a r1-0c6cef2a860f001a736d08106a76",
  "after-a-big-window@1":
    "1 06480e8e1b441f 06480e8e1b441f 06480e8e1b441f b5be01620a7e346c 0ca65f0dcd0657 r1-04b4475343f213068460ea33b76f",
  "big-orders@1":
    "1 1eb2cc9c4bec0f 1eb2cc9c4bec0f 1eb2cc9c4bec0f 6cdb43b284cff794 03250f0a92868b r1-1ae6884b15a28e1beff8683b6177",
  "both-sides@1":
    "1 1e2e0d84264342 1e2e0d84264342 1e2e0d84264342 85015df197e13e75 0cf6707b51804e r1-1612f488821250196b85176f1e9e",
  "early-dip@1":
    "1 17c89b5b8971db 17c89b5b8971db 17c89b5b8971db 5495beca97076c6f 1cca3c1326b0a7 r1-05b8db8a8fe5191b6cf471e8ebe1",
  "early-drop@1":
    "1 18a71d08ca7a54 18a71d08ca7a54 18a71d08ca7a54 fed70fc9c381002b 03d33486a7741e r1-009c9baa9b3ca704fbb35dee4fc3",
  "long-shot@1":
    "1 0eec995504187b 0eec995504187b 0eec995504187b eec3dc93bcc7b447 1846fc5842928e r1-06fb55eea1e7c411073e1aa51c66",
  "hourly-learned-odds@1":
    "1 0f49bad952b28f 1437cdcc4f4f4f 1437cdcc4f4f4f c5756a1491efe557 1439a2a4e2a350 r1-1fb78752153db517ddcd3a292d20",
  "above-98@1":
    "5 143e59adecce28 1b191b54bba991 1b191b54bba991 6f85927c71d41f24 0325c745120568 r1-1430e72315b225048cfea8f10dc2",
  "above-98@2":
    "7 1a20c3cc828e9a 178f3efa6f22dd 178f3efa6f22dd cb0933e8490150b7 101d84eb7832bc r1-169338f46902671eadafbd57ed10",
  "above-98@3":
    "9 07bcb280855f01 1c10a5d42bad8a 1c10a5d42bad8a f779f06ea07c1a81 1e75ef868e89a5 r1-182b3d86918b8102b72d0002d9e3",
  "ladder-above-98@1":
    "6 1df15ad138afe1 1cf5d0512650c3 1cf5d0512650c3 b960008b5d1273f0 126092cbc9a7f4 r1-1921933fa58b0713bcd3b31891ad",
  "pace-test@1":
    "10 09767baf60a936 18a9b0104bcf33 01404ccf8ce66e 67fa5daeea94cd55 1c4827ff6f5a24 r1-0813435a2f0dba16a3efd2b873ab",
  "pace-test@2":
    "10 164ac56a63887f 0d2bfbb8ad2b4f 1b7e025741b395 c5765ad900e67074 0d76b442479232 r1-19e23a5c2b53c61c0711dd99772e",
  "pace-test@3":
    "10 10e21f68b97b15 1edd52521807b1 01133b2c9de444 4795e5ebe8a6ad37 162b7a8ec49ab8 r1-156117c47255d412982f9a260086",
  "pace-test@4":
    "10 1a1afd563289da 1936656549dcde 11e1f66a8b92a3 96ed6d3166485fe2 1a08f2c07bfd88 r1-191f6935a22ed208de3bb905a2d3",
  "late-favorite":
    "1 0a5009c01ae01c 0a5009c01ae01c 0a5009c01ae01c b810b1f96bced3f7 0d952e65f54c41 r1-0e391680a74b6804e45949f76a50",
  "first-to-30":
    "1 15da7e42c6ac8c 15da7e42c6ac8c 15da7e42c6ac8c b660224b2cbb3bd5 037eea054e2be5 r1-16e48b6300aacd1df10430bc0805",
  "snap-back":
    "1 0b16cf98b3b1ed 0b16cf98b3b1ed 0b16cf98b3b1ed 7b1c86985025bba7 06a19ece8e707c r1-1ac2575be53b231f7cfc5e94799b",
  "follow-bitcoin":
    "1 1e448a4230f753 1e448a4230f753 1e448a4230f753 cce281a5848305c2 1380c9d13d957a r1-0c6cef2a860f001a736d08106a76",
  "after-a-big-window":
    "1 06480e8e1b441f 06480e8e1b441f 06480e8e1b441f b5be01620a7e346c 0ca65f0dcd0657 r1-04b4475343f213068460ea33b76f",
  "big-orders":
    "1 0224efafda9f0e 0224efafda9f0e 0224efafda9f0e a1f7e8d13e330c94 06f13f7c54cfe2 r1-1a7c90d3a3d6b3048b02cf05ac23",
  "both-sides":
    "1 1e2e0d84264342 1e2e0d84264342 1e2e0d84264342 85015df197e13e75 0cf6707b51804e r1-1612f488821250196b85176f1e9e",
  "learned-odds":
    "1 147779a4446438 136cba47764361 136cba47764361 40c85c625c6be408 1c1a8af953289b r1-1b6d588ca912fe0f84f8644cd82d",
  "early-dip":
    "1 17c89b5b8971db 17c89b5b8971db 17c89b5b8971db 5495beca97076c6f 1cca3c1326b0a7 r1-05b8db8a8fe5191b6cf471e8ebe1",
  "early-drop":
    "1 18a71d08ca7a54 18a71d08ca7a54 18a71d08ca7a54 fed70fc9c381002b 03d33486a7741e r1-009c9baa9b3ca704fbb35dee4fc3",
  "long-shot":
    "1 0eec995504187b 0eec995504187b 0eec995504187b eec3dc93bcc7b447 1846fc5842928e r1-06fb55eea1e7c411073e1aa51c66",
  "patient-favorite":
    "1 097616c58447a9 01fd4ce4cc1aa2 01fd4ce4cc1aa2 6dfa72f1963a2b60 1dfac56ef28f6a r1-08edf12cac8474089108ecd39002",
  "hourly-learned-odds":
    "1 0f49bad952b28f 1437cdcc4f4f4f 1437cdcc4f4f4f c5756a1491efe557 1439a2a4e2a350 r1-1fb78752153db517ddcd3a292d20",
  "edge-model":
    "1 1221db7eb7aa79 1221db7eb7aa79 1221db7eb7aa79 59cd474c36a18696 0b5c8d3f26b522 r1-1886d5d34e756a0f2aad09fb73d9",
  "edge-blended":
    "1 1abc996c863487 1abc996c863487 1abc996c863487 b2c35df9825e271a 18719e56ace502 r1-0570b06db726e5105a307c2a313f",
  "edge-nightly":
    "5 1a56521b340166 1a56521b340166 1a56521b340166 84426fab5bb8d267 16cca41c4deabf r1-0a488f2aaa2fc8154dfadf74dc26",
  "edge-package":
    "11 0cc37499652ba5 0cc37499652ba5 0cc37499652ba5 14cde97feee874e2 16ad1f578e86be r1-08b68fc549ee1a175046fc3e046f",
  "edge-max":
    "7 0fcd17e2619dd8 0fcd17e2619dd8 0fcd17e2619dd8 4936185cd172b385 02bf8cd6b6ffe8 r1-1e7fac445606ad0dc4dbf4e26d2d",
  "edge-up-to":
    "2 1b5be60f543086 1b5be60f543086 1b5be60f543086 fbe5fabe38292ef5 14d4d88a6ffe7b r1-02301d9e6cc2aa0a696bb840a0be",
  "edge-minute":
    "8 05d3dc613a2f75 0ae643a463a022 17ebd270534739 85a80dcfb153fa4d 069b5980f7880d r1-055bc861a84af30823367b2ca406",
  "edge-pace":
    "10 1bbde8ecbed05b 1bbde8ecbed05b 1592b21fe0775c 2eeafb9ca9c834e1 1a87c4af195b57 r1-000fd330926aca197649e478efed",
  "edge-stop-line":
    "9 145f28fbba0e8b 145f28fbba0e8b 145f28fbba0e8b 3b8b5ff78c689a5b 16ff6aa0c8ab44 r1-1b0c71c13240a6168de665deb721",
  "edge-reversal":
    "1 01c6c321aff6f5 01c6c321aff6f5 01c6c321aff6f5 cdd9d1936ac2a20a 0d2350d0d31810 r1-0f20f99865f1df0fb0b61b37cadc",
  "kelly-edge":
    "1 0e1ba9b6658ff9 114be71228ea99 114be71228ea99 59cd474c36a18696 076284dc97fe72 r1-06a77de83965c31a9e1939b69586",
  "kelly-old":
    "1 1dc55ea08ca9de 0607f3ef81d4ed 0607f3ef81d4ed 3a7dfe10620a1d05 032327cd0d169d r1-1e56f86bb97bd41f45e5ce8f99c6",
  dollars:
    "1 13a52e8401d26c 13a52e8401d26c 13a52e8401d26c 3a7dfe10620a1d05 131829cca9a8fe r1-12b9c2076206ee0f0fd26de2e750",
  "price-move":
    "1 0285bd01a3c0b1 0285bd01a3c0b1 0285bd01a3c0b1 5dc7ed540332eea1 116ddadeffa388 r1-0e0219e14bdcf11178f50b068786",
  "bitcoin-move":
    "1 09fe20945c8587 09fe20945c8587 09fe20945c8587 44f34d4bc6f3515d 14d4e1a1c8b189 r1-03f6ff67359a3819d23b72c71a73",
  leader:
    "1 15203dbc0077aa 15203dbc0077aa 15203dbc0077aa 3eaa79eaf001cc6c 1d76c9e6b6f8cd r1-0841b9e2bf173200a04d5d3d5ac6",
  "last-window":
    "1 0c37a21d188abf 0c37a21d188abf 0c37a21d188abf 396c90f2f4d7ae60 073cac48e414c9 r1-0c842b536c294418a80002437c8f",
  quotes:
    "1 0079bfbe36c7ae 0079bfbe36c7ae 0079bfbe36c7ae b116a42053c4366b 1575614ac975b5 r1-1c9bcbfba30ebf1121abc434340f",
  above:
    "1 1c25e3bd32ab63 1c25e3bd32ab63 1c25e3bd32ab63 50c231f5f5d6daa0 0d0167cf57068d r1-10044dfdab7f02046d28b292685c",
  range:
    "1 08c1eb88e4b59d 08c1eb88e4b59d 08c1eb88e4b59d f86795da1cc13aff 12f116d45927f2 r1-14b36e3498e5eb034015ac7cfc31",
  ladder:
    "6 1daec6abcde956 1daec6abcde956 1daec6abcde956 aa69cf39e9938f57 187caad2894d94 r1-1f379419f7afc21bc157fb328d36",
}

describe("rules that exist", () => {
  it("are all valid", () => {
    for (const [name, rule] of Object.entries(MADE))
      expect(parseRule(rule), name).toMatchObject({ ok: true })
  })

  it("are all what they were", () => {
    expect(
      Object.fromEntries(
        Object.entries(RULES).map(([name, rule]) => [name, row(rule)])
      )
    ).toEqual(BEFORE)
  })
})
