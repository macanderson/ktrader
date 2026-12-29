/**
 * A record of runs as it is in storage, letter by letter as it was saved. All of it is
 * made up.
 *
 * Nothing here ever changes. When a test can no longer read one of them, the code is
 * wrong and not the document: a person would lose what they have saved. Add a new
 * document when the shape changes, and keep the old ones.
 */

export const STORED_RECORD =
  '{"runs":[{"id":"run-1","ts":1798463700000,"datasetVersion":"v1","ruleHash":"0b6fcdd3003aa7","rule":{"version":1,"market":"updown","entry":{"kind":"edge","minEdge":2,"odds":"blended"},"filters":{"secondsLeft":{"min":60,"max":600},"price":{"min":10,"max":90},"maxSpread":3,"hours":{"from":9,"to":17},"skipNews":true},"order":{"kind":"wait","offset":1,"cancelAfter":30,"cancelOnMove":null},"exit":{"target":10,"stop":null,"after":null,"beforeClose":20,"onReversal":false,"targetStyle":"wait"},"size":{"kind":"kelly","fraction":0.25,"maxDollars":20},"maxEntries":1,"cooldown":0},"reaction":{"kind":"bot","delayMs":250},"locked":false,"from":1790000000000,"to":1791000000000,"end":{"kind":"result","ts":1798463760000,"stats":{"trades":2,"markets":2,"days":1,"net":-0.5,"margin":1.5,"t":-0.2,"winRate":0.5,"avgPaid":0.5,"pnl":-10000,"fees":3500,"maxDrawdown":10000,"worstDay":-10000,"bestDay":-10000},"verdict":"too_few"}},{"id":"run-2","ts":1798463800000,"datasetVersion":"v1","ruleHash":"0d1ad0aa153f16","rule":{"version":1,"market":"updown","entry":{"kind":"edge","minEdge":2,"odds":"blended"},"filters":{"secondsLeft":{"min":60,"max":600},"price":{"min":10,"max":90},"maxSpread":3,"hours":{"from":9,"to":17},"skipNews":true},"order":{"kind":"take","maxSlippage":1},"exit":{"target":null,"stop":null,"after":null,"beforeClose":null,"onReversal":false,"targetStyle":"wait"},"size":{"kind":"contracts","contracts":1},"maxEntries":9,"cooldown":0,"every":60},"reaction":{"kind":"hand","delayMs":6000},"locked":false,"from":1790000000000,"to":1791000000000,"end":null}]}'
