# Lane K: Bot page

Files: `apps/web/app/(app)/bot/**`, `apps/web/components/views/bot.tsx`, `apps/web/app/api/bot/**`.

The web app never places an order. It writes commands for the bot into the control document and reads its status.

1. Status: paper or real, armed or not, the rule and its checksum, open orders, positions, today's result, the distance
   to each stop, and the last heartbeat. If the heartbeat is older than a minute, the page says the bot is not running.
2. Actions: arm, disarm, stop now, change limits. Each asks `can()`, takes a viewer, and is written to the audit log.
   Arming real money needs the bot's own switch as well, and the page says so when it is missing.
3. History: every order with its reason, and the signal log with the result of the chain check.
4. Tests: each action with and without permission, a stale heartbeat, and a browser test at a phone and a desktop size.
