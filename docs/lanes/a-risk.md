# Lane A: order limits and the stop rule

Files: `packages/core/src/risk/**`, `ticks.ts`, `orders.ts`, `sim/**`, `DEFAULT_LIMITS` in `bot.ts`, and the follow-up
edits wherever a changed type is built, checked or put into words.

1. `checkOrder` refuses every broken input: no side, no id, no time in force, a negative size, a negative cost of the
   position, an open order that reports more filled than its size, and anything else that is missing or makes no sense.
   A seeded test breaks one field at a time and proves the answer is never yes. `isValidPrice` refuses 0 and 1.00.
2. A stop for the fall from the best point: `maxDrawdown` in `RiskLimits`, the best point kept in the `Account`,
   a matching `StopReason`, and `lossStop` returning it.
3. The simulator test with an unreliable exchange: answers that are late, lost, repeated or out of order, refused orders
   and part fills. Nothing looks ahead, no fill is better than the true price, money and positions add up exactly.
