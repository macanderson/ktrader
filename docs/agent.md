# The in-app agent

The owner asks in plain words, in a panel on every page. The agent reads everything the
backend knows, draws charts, and does whatever the app can do, at once and without asking.
Two guards bind it: it cannot send money to anybody else, and it gives the bot with real
money only our best strategies.

```mermaid
flowchart LR
  panel["Panel in the web app"] -->|message| turn["/api/agent/turn"]
  turn <-->|"loop: what to do next"| stella["Stella server"]
  turn -->|"one model, one effort"| provider["Anthropic, OpenRouter<br/>or another provider"]
  turn --> invoke
  mcp["/api/mcp"] --> invoke
  http["/api/capabilities"] --> invoke
  cli["apps/cli"] --> http
  registry["packages/capabilities<br/>one contract each"] -.-> invoke
  invoke["invoke()"] -->|read| data[("Storage, Kalshi")]
  invoke -->|change| card["Change, written down"]
  card --> carry["carry()"] --> data
```

| Part                              | Its one job                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `packages/capabilities`           | The contracts: name, words, input, effect. The log of changes (`approval.ts`). No storage               |
| `packages/agent`                  | One turn: Stella's protocol and the APIs of Anthropic and OpenAI. Knows nothing of trading or storage   |
| `apps/web/server/capabilities`    | What each contract does (`handlers.ts`), the one way in (`invoke.ts`), the one way through (`carry.ts`) |
| `apps/web/server/agent`           | The prompt, the provider with its key, and a turn put together                                          |
| `apps/web/{lib,components}/agent` | The panel, the cards and the charts                                                                     |
| `apps/web/server/shepherd`        | The agent that wakes by itself and looks after ktrader: `docs/shepherd.md`, section 4                   |
| `apps/cli`                        | The `ktrader` command. It reads the list of capabilities from the web app                               |

## Add something the backend can do

1. Add the contract to `packages/capabilities/src/registry.ts` with one effect of
   `CapabilityEffect` in `packages/core/src/platform/capability.ts`. One that sends money to
   anybody but the account's owner, or lets anybody else take it, has the effect `money`.
2. Bind it in `apps/web/server/capabilities/handlers.ts`. The types name what is missing. One that
   puts a strategy on a bot asks `notOurBest` in `our-best.ts` first. One that is about one bot names it
   `bot`: `invoke()` finds it on the list then, and refuses one that is not there.

The agent, MCP, the CLI and HTTP then have it. `parity.test.ts` fails when an address of the app,
a command of a bot, a change of the list of bots or a scheduled job has no capability.

## The two guards, and nothing else

| An agent cannot                                                   | Where it is refused                                                       |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Send the owner's money to anybody else                            | `callProblem` in core: the effect `money` is `PERSON_ONLY`                |
| Give a bot with real money a strategy that is not one of our best | `notOurBest` in `our-best.ts`, which asks `isOurBest` in `setup-parts.ts` |

- No capability has the effect `money` today, so there is nothing to refuse yet. A new one is refused
  to every agent from its first day.
- **Our best** is `BEST_SETUPS` in `packages/core/src/strategy/catalog.ts`: a rule on the contracts it was
  tested on, in the newest version that the bot's engine can trade. `bot_status` lists them under
  `bestSetups`. A strategy goes onto that list when its tests show that it makes more than
  what is there, and agents can use it from then on.
- What is on a bot with real money already stays allowed there, because a person may have chosen it. On paper
  an agent tries any strategy. The share of each strategy, the money and the limits are free, and so are the
  number of bots and the share of the capital that each one with real money has.
- Everything else happens at once, whoever asks. Do not add an approval, a mandate or a limit for
  agents: the owner had them and took them out.
- **The guards bind a program that holds a token, and the agent of the panel.** Whoever uses a browser
  that is signed in to ktrader is the owner for the server, and so is software that drives this
  browser: `senderOf` in `apps/web/lib/owner/sender.ts` tells pages from programs, and no more. So give a
  program the token and never that browser. With the lock open (`docs/architecture.md`, "The owner
  lock") everybody who reaches the address is the owner.

How a change is made:

- `invoke()` writes every change down before it is made, and `carry()` makes it once and notes what came
  of it. A change that cannot be written down is not made. Two at the same moment both happen.
- **Nothing that was written down is dropped.** The oldest entries move from the list into the record
  beside it (`fileOld` in `store.ts`): pages that are written once and never changed. `approvals_list`
  reads the list, then the record page by page.
- `carry()` works the change out anew first. When anything it rests on has moved since it was written
  down, nothing happens and the caller asks again.
- **A change that has begun comes to its end,** also when nobody waits for the answer any more: the owner
  closed the page, or the agent's time was up. One that has not begun by then is not made.
- Each command to a bot is in the list of commands of that bot as well, with who gave it: the owner on
  the Bot page, or which agent (`CommandEntry.by`). `bot_status` and `bot_history` tell it. A change of
  the list of bots is written down the same way (`list-log.ts`), and `bots_list` tells the newest.
- A card in the panel says everything that a change did. A start on a strategy, another strategy and a
  new version can end the paper run for good, and the card says it with the sentence of the Bot page.
  `bot-runs.test.ts` holds the size and the limits of each card against what is stored after the change.
  A card for several strategies names each one with its coins, its share of the stake, and whether the
  share grows.
- What the database refuses, it refuses for everybody: a change to a part of a run, and deleting a run
  on an exchange (`packages/db/src/deleted-runs.ts`).
- MCP and the CLI use `AGENT_ACCESS_TOKEN`. **Whoever holds it can start and stop the bot with real
  money**, set its size, and delete a run on paper. Keep it like the key of the bot. The route of the
  panel refuses it, and refuses a request from another site.

## Coding sessions

`coding_start` hands work on code to Stella's server (`apps/stella/README.md`): a session with a
checkout, a branch and a conversation of its own, several at once. `coding_list`, `coding_read`,
`coding_send` and `coding_stop` do the rest, for the panel, MCP and the CLI alike. The server keeps
the sessions, and the web app only passes on (`server/capabilities/coding.ts`). A session takes the
model and effort of the agent unless it is given others, and the key that the server has.

```bash
node apps/cli/bin/ktrader.mjs coding_start --title "Fix the footer" --task "On the start page the footer …"
node apps/cli/bin/ktrader.mjs coding_list
```

## Research papers

`arxiv_search` (`arxiv.ts` beside `handlers.ts`) finds papers on arXiv through its public API. It answers with
the description of a paper, never with its text.

- **What arXiv allows** (its [terms](https://info.arxiv.org/help/api/tou.html)): to keep and show the
  descriptions, and to send one request every three seconds over one connection, for all our servers together.
  Its PDFs and sources may not be served from ours, so an answer has the address of each paper.
- **Whose turn it is** stands in `arxiv/turns.json`. A search waits up to 30 seconds for its turn. After a failure
  nobody asks for a minute, or for as long as arXiv says.
- **The same search is sent once a day**, because arXiv adds papers once a day and asks for that. The answers of
  the day are in the same document.
- The words of a search go to arXiv. The contract tells the model to name nothing private in them.

## Which model answers

One model of one provider, with one effort, answers every message. Nothing else steps in for it: when
it cannot answer, the panel says why. Until somebody changes it, that is the newest Opus at
Anthropic with medium effort.

| Provider   | API                                  | Model                                                                  | Effort               |
| ---------- | ------------------------------------ | ---------------------------------------------------------------------- | -------------------- |
| Anthropic  | Anthropic's, through its own SDK     | The newest of a family (`newest:opus`) or one version. Per message too | One the model takes  |
| OpenRouter | OpenAI's (`openai.ts`)               | One name, as OpenRouter writes it                                      | One, or none is sent |
| Another    | Either one, at an `https://` address | One name, as the provider writes it                                    | One, or none is sent |

- **Where it is chosen.** Settings, Agent (`/settings/agent`), or the capability `agent_settings_save`.
  `server/agent/provider.ts` keeps it in `agent/<account>/provider.json`.
- **For each message.** At Anthropic, and only there, two lists below the message pick another model and
  effort. They belong to the conversation. A new one starts with the settings.
- **The newest version.** The list of models comes from Anthropic and is kept for an hour, so a new
  version answers without a change here. `KNOWN_CLAUDES` in `claude.ts` stands in while there is no key.
- **The key.** One saved in the app goes before one in the environment. It is locked with
  `OWNER_ACCESS_KEY` before it is stored (`server/agent/key.ts`), and opens for one account and one
  server only: another address needs the key again. When `OWNER_ACCESS_KEY` changes, enter it again. Only
  the page of the owner can save one. It is no input of a capability, because the log of changes
  writes inputs down, and no answer has it.
- **The cost.** Each answer shows its model, and its cost where that is known: OpenRouter says it, and
  `costOf` knows Anthropic's prices. A message stops at `AGENT_TURN_LIMIT_USD`, where an answer without a
  known cost counts as its tokens at the dearest price that is known (`purse.ts`).
- **The shepherd** asks the same model with the same effort. What one of its wakes may cost is a
  setting of its own (`docs/jobs.md`, "The shepherd's job").
- OpenRouter is told not to use a provider that keeps or trains on what it is sent.
- **What providers do differently** is in `fieldsFor` in `openai.ts`, and nowhere else.

## Set it up

1. **The engine.** It runs on Stella's server on AWS, together with the coding sessions.
   `apps/stella/README.md` says how to set that up.

2. **The web app.** Set these for production and deploy again:

   | Variable                  | What it is                                                                      |
   | ------------------------- | ------------------------------------------------------------------------------- |
   | `STELLA_URL`              | The address of Stella's server, with `https://`                                 |
   | `STELLA_TOKEN`            | Its password. `apps/stella/README.md` says how to read it                       |
   | `ANTHROPIC_API_KEY`       | Optional. A key of Anthropic, when none is saved in the settings                |
   | `OPENROUTER_API_KEY`      | Optional. The same for OpenRouter                                               |
   | `AGENT_ACCESS_TOKEN`      | Optional. For MCP and the CLI, 32 characters or more: `openssl rand -base64 36` |
   | `AGENT_TURN_LIMIT_USD`    | Optional. The most that one message may cost. 2 unless set                      |
   | `SHEPHERD_WAKE_LIMIT_USD` | Optional. Switches the shepherd on: what one wake may spend on models, like `2` |

   Then open Settings, Agent, enter the key of the provider and press Save. It asks the model for one
   word and says whether that worked.

3. **Another agent, over MCP.** The address is `https://<your ktrader>/api/mcp`, with the header
   `Authorization: Bearer <AGENT_ACCESS_TOKEN>`.

4. **The command line.** It runs with Node alone, nothing has to be installed. Set
   `KTRADER_TOKEN` to the value of `AGENT_ACCESS_TOKEN`, then:

   ```bash
   node apps/cli/bin/ktrader.mjs help
   node apps/cli/bin/ktrader.mjs bot_status --bot paper
   ```

   It asks the owner's ktrader. `KTRADER_URL` names another one. Exit code 1 means that it
   was not done, and the command says why, or that the connection broke before the answer: then
   it says to look first, because the command may be done.

   `node scripts/agent-access.mjs`, typed in the checkout on the owner's computer, does the work
   in Vercel for this step and the next: it makes both passwords, saves them in `.env.local` at
   the root, sets them on the project and deploys production again. Then:
   `node --env-file=.env.local apps/cli/bin/ktrader.mjs bot_status --bot paper`. With `--new` it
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

What is logged, and what the page is sent of a turn, passes `withoutSecrets` in
`apps/web/server/secrets.ts`. It knows a secret setting by its name, and `secrets.test.ts` fails when the
code reads one that nobody sorted.

A conversation is kept in the browser's tab and nowhere else. Changes and what came of them are in the
Blob store, below `agent/<account>/`.
