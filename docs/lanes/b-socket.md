# Lane B: the Kalshi socket must never show a wrong order book as current

Files in `packages/kalshi/src`: `connection.ts`, `socket.ts`, `orderbook.ts`, `normalize.ts`, `wire.ts`, `testing/**`.

1. A review found that with random interruptions about 1 run in 180 ended with a wrong order book that was not marked as
   out of date. Build a seeded test with a stand-in socket that keeps the true books and loses, repeats, delays and
   reorders messages. Find the cause, fix it there, run at least 20,000 seeds clean, and keep a fast part of the test.
2. Look for the same kind of fault nearby: stale flags after a reconnect, gaps in the sequence, late snapshots.
3. `normalize.ts` `floorFrom`: when the strike in Kalshi's words differs from the number, the words win.
