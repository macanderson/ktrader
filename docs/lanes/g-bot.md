# Lane G: the paper bot

Files: `apps/bot/**`, the gateway part of `packages/core/src/engine.ts`, `packages/core/src/bot.ts` (plan and status
shapes), `packages/kalshi/src/gateway.ts`, `packages/db/src/bot*.ts`, `docs/bot.md` (new).

The bot is the only part that may place an order. It trades on paper unless `BOT_ALLOW_LIVE=true` is set and the owner
has armed it freshly. Read "Bot" in `docs/architecture.md` and step 7 of `docs/handoff.md` first.

1. Extend `OrderGateway` as the handoff describes: `problem`, `start`, `stop`, `renew`, `onOrder`, `onHalt`. A paper
   gateway fills against the live order book with the simulator's fill rules, never better than the true price.
2. `apps/bot/src/main.ts`: join the hub (`packages/live`), run the engine with the plan's rule (default
   `learned-odds`), pass every order through `checkOrder` and the limits of `packages/core/src/risk`, including the stop
   for the fall from the best point (lane A).
3. Save each order before `place()` is called, and its result after. After a restart, the bot reads its open orders and
   positions back and never places an order twice.
4. A signal log that cannot be edited afterwards: each line holds the signal, the time, the prices seen and the hash of
   the line before it. The line is written before the window's result is known. A checker proves the chain.
5. The frozen rule: the bot refuses to start a counted run if the rule's checksum differs from the one in the plan.
6. Commands and status through the documents in `packages/db` (arm, disarm, stop, limits). The bot never takes a command
   from the browser directly.
7. Then the demo exchange: the same code against Kalshi's demo API through `KalshiGateway`, behind its own switch.
8. Tests with the mock exchange in `packages/kalshi/src/testing`: lost connections, late and repeated answers, refused
   orders, part fills, a restart in the middle of an order, a stop that fires while orders are open. No test places a
   real order, and a test proves that live mode is refused without the switch and a fresh arm.
