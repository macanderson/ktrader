/**
 * One body of every schema version, as it was stored when that version was new, and
 * its hash. The hash was worked out by another program.
 *
 * Nothing in this list ever changes. If a test says that a hash has moved, the code is
 * wrong and not the list: every strategy that was saved would lose its name. A new
 * schema version adds a line.
 */
export interface FrozenBody {
  schemaVersion: number
  /** JSON as it came from the database, with its keys in no order and a number that needs rounding. */
  stored: string
  hash: string
}

export const FROZEN: readonly FrozenBody[] = [
  {
    schemaVersion: 1,
    stored:
      '{"schemaVersion":1,"contractTypeId":"btc-15m","version":1,"market":"updown","entry":{"kind":"price_move","move":4.1,"seconds":60,"stance":"follow"},"filters":{"secondsLeft":{"min":120,"max":840},"price":{"min":20,"max":79.99999999999999},"maxSpread":3,"hours":{"from":9,"to":17},"skipNews":true},"order":{"kind":"wait","offset":-1,"cancelAfter":60,"cancelOnMove":2.5},"exit":{"target":8,"stop":12.5,"after":300,"beforeClose":60,"onReversal":true,"targetStyle":"wait"},"maxEntries":2,"cooldown":30}',
    hash: "138a915b469a07d06b7cadb45c933048d549015c5c9f0cf6cfb1484d4f63b1ef",
  },
]
