# The in-app agent

The owner asks in plain words, in a panel on every page. The agent reads everything the
backend knows, draws charts, and asks for changes. It cannot make a change itself: each
one waits for the owner's yes.

```mermaid
flowchart LR
  panel["Panel in the web app"] -->|message| turn["/api/agent/turn"]
  turn <-->|"loop: what to do next"| stella["Stella server"]
  turn -->|"cheapest model that fits"| router[OpenRouter]
  turn --> invoke
  mcp["/api/mcp"] --> invoke
  http["/api/capabilities"] --> invoke
  cli["apps/cli"] --> http
  registry["packages/capabilities<br/>one contract each"] -.-> invoke
  invoke["invoke()"] -->|read| data[("Storage, Kalshi")]
  invoke -->|change| card["Request, written down"]
  owner["The owner's yes"] --> approve["approve()"]
  card --> approve --> data
```

| Part                              | Its one job                                                                                               |
| --------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `packages/capabilities`           | The contracts: name, words, input, effect. The rules of an approval and of a yes. No storage              |
| `packages/agent`                  | One turn: Stella's protocol, OpenRouter, the choice of model. Knows nothing of trading or storage         |
| `apps/web/server/capabilities`    | What each contract does (`handlers.ts`), the one way in (`invoke.ts`), the one way through (`approve.ts`) |
| `apps/web/server/agent`           | The prompt, the settings, and a turn put together                                                         |
| `apps/web/{lib,components}/agent` | The panel, the cards and the charts                                                                       |
| `apps/cli`                        | The `ktrader` command. It reads the list of capabilities from the web app                                 |

## Add something the backend can do

1. Add the contract to `packages/capabilities/src/registry.ts` with one effect of
   `CapabilityEffect` in `packages/core/src/platform/capability.ts`. `read` and `study` answer at
   once. Every other effect asks the owner first.
2. Bind it in `apps/web/server/capabilities/handlers.ts`. The types name what is missing.
3. One that answers at once also goes onto `WITHOUT_ASKING` in `may-call.ts`, by hand.

The agent, MCP, the CLI and HTTP then have it. `parity.test.ts` fails when an address of the app,
a command of the bot or a scheduled job has no capability.

## Nothing changes without a yes

- `invoke()` only writes a change down as a request, whoever asks. `approve()` is the only
  code that carries one out. Only the approvals route and the owner's own message reach it, and
  `boundary.test.ts` fails when anything else imports it. No model, tool, MCP client or command
  has a way to answer a request.
- `callProblem` in core, the rule of `docs/shepherd.md`, is asked on every way in (`may-call.ts`). The
  agent, MCP, the CLI and HTTP are agents there: they may read, run a backtest and ask. The owner who
  says yes is a person. So a change that slipped past the requests would still be refused.
- **An instruction is never an approval.** "Turn on the live money trade bot" makes a card. The
  answer comes after it: the button, or a clear yes in the next message.
- **A yes in words counts** only when all of this holds: the card was on the owner's screen, it is
  the only one that waits in this conversation, the agent of the app asked for it, and `readAnswer` in
  `yes.ts` finds a plain yes that names nothing else. Code reads the yes, not a model. "Yes, but
  only 5 contracts" is no yes.
- A request ends after 10 minutes. On a yes it is worked out anew, and when anything the card said is
  different by then, nothing happens. It is carried out once at most.
- A card says everything that a yes changes. A start on a strategy, another strategy and a new version can
  end the paper run for good, and the card says it with the sentence of the Bot page. `bot-runs.test.ts`
  holds the size and the limits of each card against what is stored after the yes. A card for several
  strategies names each one with its coins, its share of the stake, and whether the share grows.
- MCP and the CLI use `AGENT_ACCESS_TOKEN`. It opens reading and asking. The routes for approvals and
  for the panel refuse it, and those also refuse a request from another site.
- The Bot page works as before. A click there is the owner's own act and needs no second yes.

## Which model answers

`packages/agent/src/models.ts` gives each model a grade from 1 to 3. A turn starts at the lowest
grade that fits the message and takes the cheapest model of that grade, by the prices that
OpenRouter lists at that hour. When a model misuses the tools or does not answer, the turn goes on with
the next one. OpenRouter is told not to use a provider that keeps or trains on what it is sent.
Each answer shows its cost and its models. A message stops at `AGENT_TURN_LIMIT_USD`.

## Set it up

1. **The engine.** On a small server of its own with Docker and a domain name, copy
   `packages/agent/deploy/compose.yaml` and write `.env` beside it:

   ```bash
   echo "STELLA_DOMAIN=stella.example.com" > .env
   echo "STELLA_TOKEN=$(openssl rand -hex 32)" >> .env
   docker compose up -d
   curl https://stella.example.com/healthz
   ```

   Do not put it on the bot's server.

2. **The web app.** Set these for production and deploy again:

   | Variable               | What it is                                                                      |
   | ---------------------- | ------------------------------------------------------------------------------- |
   | `OPENROUTER_API_KEY`   | A key of OpenRouter. Give it a credit limit there                               |
   | `STELLA_URL`           | The address of the engine, with `https://`                                      |
   | `STELLA_TOKEN`         | The same token as in its `.env`                                                 |
   | `AGENT_ACCESS_TOKEN`   | Optional. For MCP and the CLI, 32 characters or more: `openssl rand -base64 36` |
   | `AGENT_MODELS`         | Optional. Other models with their grades: `maker/model:1, maker/other:2`        |
   | `AGENT_TURN_LIMIT_USD` | Optional. The most that one message may cost. 0.50 unless set                   |

3. **Another agent, over MCP.** The address is `https://<your ktrader>/api/mcp`, with the header
   `Authorization: Bearer <AGENT_ACCESS_TOKEN>`.

4. **The command line.** Set `KTRADER_URL` and `KTRADER_TOKEN`, then:

   ```bash
   pnpm --filter cli ktrader help
   pnpm --filter cli ktrader bot_status --side paper
   ```

   Exit code 3 means that the change waits for a yes in the app.

A conversation is kept in the browser's tab and nowhere else. Requests and what came of them are in
the Blob store.
