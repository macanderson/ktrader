# The in-app agent

The owner asks in plain words, in a panel on every page. The agent reads everything the
backend knows, draws charts, and runs the bots: it starts and stops them, chooses their
strategies and versions, and sets their money and limits. What was recorded, a permission
and moving money out stay with the owner: there it can only ask.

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
  invoke -->|change| card["Change, written down"]
  card -->|"a bot or a setting: at once"| carry["carry()"] --> data
  card -->|"a record: waits"| approve["approve()"] --> carry
  owner["The owner's yes"] --> approve
```

| Part                              | Its one job                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `packages/capabilities`           | The contracts: name, words, input, effect. The rules of an approval and of a yes. No storage            |
| `packages/agent`                  | One turn: Stella's protocol, OpenRouter, the choice of model. Knows nothing of trading or storage       |
| `apps/web/server/capabilities`    | What each contract does (`handlers.ts`), the one way in (`invoke.ts`), the one way through (`carry.ts`) |
| `apps/web/server/agent`           | The prompt, the settings, and a turn put together                                                       |
| `apps/web/{lib,components}/agent` | The panel, the cards and the charts                                                                     |
| `apps/cli`                        | The `ktrader` command. It reads the list of capabilities from the web app                               |

## Add something the backend can do

1. Add the contract to `packages/capabilities/src/registry.ts` with one effect of
   `CapabilityEffect` in `packages/core/src/platform/capability.ts`. The effects on `PERSON_ONLY`
   there ask the owner first: `permission`, `money` and `record`. The others happen at once.
2. Bind it in `apps/web/server/capabilities/handlers.ts`. The types name what is missing.
3. One that answers at once also goes onto `WITHOUT_ASKING` in `may-call.ts`, by hand.

The agent, MCP, the CLI and HTTP then have it. `parity.test.ts` fails when an address of the app,
a command of the bot or a scheduled job has no capability.

## What happens at once, and what waits for a yes

| Effect                          | An agent                                                       |
| ------------------------------- | -------------------------------------------------------------- |
| `read`, `study`                 | Gets the answer                                                |
| `setting`, `strategy`, `power`  | Makes the change at once, with real money and on paper         |
| `permission`, `money`, `record` | Writes a request down, and only the owner's yes carries it out |

- `invoke()` writes every change down before it is made, whoever asks, and `carry()` makes it
  and notes what came of it. `approvals_list` reads the list. A change that cannot be written
  down is not made.
- `approve()` is the only code that answers a request. Only the approvals route and the owner's
  own message reach it, and `boundary.test.ts` fails when anything else imports it. No model,
  tool, MCP client or command has a way to answer a request.
- `callProblem` in core, the rule of `docs/shepherd.md`, is asked on every way in (`may-call.ts`). The
  agent, MCP, the CLI and HTTP are agents there. The owner who says yes is a person. So a request
  that slipped past the list would still be refused.
- **An instruction is never an approval.** "Delete that paper run" makes a card. The
  answer comes after it: the button, or a clear yes in the next message.
- **A yes in words counts** only when all of this holds: the card was on the owner's screen, it is
  the only one that waits in this conversation, the agent of the app asked for it, and `readAnswer` in
  `yes.ts` finds a plain yes that names nothing else. Code reads the yes, not a model. "Yes, but
  only that one" is no yes.
- A request ends after 10 minutes. On a yes it is worked out anew, and when anything the card said is
  different by then, nothing happens. It is carried out once at most.
- A card says everything that a change does, before it when it waits and after it when it does not. A start on a strategy, another strategy and a new version can
  end the paper run for good, and the card says it with the sentence of the Bot page. `bot-runs.test.ts`
  holds the size and the limits of each card against what is stored after the change. A card for several
  strategies names each one with its coins, its share of the stake, and whether the share grows.
- MCP and the CLI use `AGENT_ACCESS_TOKEN`. **Whoever holds it can start and stop the bot with real
  money**, change what it trades and set its size. Keep it like the key of the bot. The routes for approvals and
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

4. **The command line.** It runs with Node alone, nothing has to be installed. Set
   `KTRADER_TOKEN` to the value of `AGENT_ACCESS_TOKEN`, then:

   ```bash
   node apps/cli/bin/ktrader.mjs help
   node apps/cli/bin/ktrader.mjs bot_status --side paper
   ```

   It asks the owner's ktrader. `KTRADER_URL` names another one. Exit code 3 means that the
   change waits for a yes in the app.

   `node scripts/agent-access.mjs`, typed in the checkout on the owner's computer, does the work
   in Vercel for this step and the next: it makes both passwords, saves them in `.env.local` at
   the root, sets them on the project and deploys production again. Then:
   `node --env-file=.env.local apps/cli/bin/ktrader.mjs bot_status --side paper`. With `--new` it
   replaces both. It cannot save the network secrets of a cloud environment, a person does that.

5. **A cloud session** (Claude Code on the web). It uses the same command and never sees the
   token: the environment keeps it, and the network of the session adds it to each request.
   In the settings of the environment, save a network secret for `ktrader-alpha.vercel.app`, as a
   bearer token with the value of `AGENT_ACCESS_TOKEN`. That also lets the session reach the
   host. Do not set `KTRADER_TOKEN` there. A session can show the form for it by itself, with its
   tool `request_credential`. Never paste the token into a chat.

   When Vercel's own login (Deployment Protection) stands before the site, the token alone does
   not get through. In Vercel, add a secret under Settings, Deployment Protection, Protection
   Bypass for Automation. Save it as a second network secret for the same host, in the header
   `x-vercel-protection-bypass` and without a word before it. This is done in the settings of the
   environment, because the form in a session cannot use that header. On your own computer, set
   it as `VERCEL_AUTOMATION_BYPASS_SECRET`. MCP clients send the same header.

   The command says what is missing: "did not answer" is a host that the network does not allow,
   and "does not know this caller" is a token that is missing, wrong or shorter than 32 characters.

A conversation is kept in the browser's tab and nowhere else. Changes, requests and what came of them
are in the Blob store.
