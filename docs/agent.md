# The in-app agent

The owner asks in plain words, in a panel on every page. People know the agent as K Agent
(ADR 0017). Stella is the server behind it. The shepherd is another agent, with its own name. The agent reads everything the
backend knows, draws charts, and does whatever the app can do, at once and without asking.
One guard binds it: it cannot send money to anybody else.

```mermaid
flowchart LR
  panel["Panel in the web app"] -->|message, queue, stop| doors["/api/agent/message<br/>/api/agent/queue<br/>/api/agent/stop"]
  doors --> turn["runAnswer(), tied to no request"]
  turn -->|each part as it comes| chats[("Conversations")]
  chats -->|"/api/agent/chat: what is new since the page's place"| panel
  turn <-->|"loop: what to do next"| stella["Stella server"]
  turn -->|"the first key that answers, with its model and effort"| provider["Anthropic, OpenRouter<br/>or another provider"]
  turn --> invoke
  mcp["/api/mcp"] --> invoke
  http["/api/capabilities"] --> invoke
  cli["apps/cli"] --> http
  registry["packages/capabilities<br/>one contract each"] -.-> invoke
  invoke["invoke()"] -->|read| data[("Storage, Kalshi")]
  invoke -->|change| card["Change, written down"]
  card --> carry["carry()"] --> data
```

| Part                              | Its one job                                                                                              |
| --------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `packages/capabilities`           | The contracts: name, words, input, effect. The log of changes (`approval.ts`). No storage                |
| `packages/agent`                  | One turn: Stella's protocol and the APIs of Anthropic and OpenAI. Knows nothing of trading or storage    |
| `apps/web/server/capabilities`    | What each contract does (`handlers.ts`), the one way in (`invoke.ts`), the one way through (`carry.ts`)  |
| `apps/web/server/agent`           | The prompt, the provider with its key, a turn put together, and the conversations ("How an answer runs") |
| `apps/web/{lib,components}/agent` | The panel, the cards and the charts                                                                      |
| `apps/web/server/shepherd`        | The agent that wakes by itself and looks after ktrader: `docs/shepherd.md`, section 4                    |
| `apps/cli`                        | The `ktrader` command. It reads the list of capabilities from the web app                                |

## How an answer runs

**An answer belongs to the server and not to a page.** `/api/agent/message` writes the message down and returns. From
then on `runAnswer` works the answer out to its end, whoever reads it or nobody. A page that is closed, a phone that
sleeps or a network that is gone ends nothing. Only Stop, the limits of a message and a failure do.

| File in `apps/web`                        | Its one job                                                                                        |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `server/agent/chats.ts`                   | Where conversations lie, and how they are read, copied and deleted                                 |
| `server/agent/own-document.ts`            | Checks at each read that a document is the tenant's (`tenantOf`)                                   |
| `server/agent/run.ts`                     | Works one answer out, saves each part, hands it on, holds "no change twice", begins what waits     |
| `server/agent/queue.ts`                   | The messages that wait, and when they are held. Pure. `lib/agent/queue.ts` has the steps           |
| `server/agent/follow.ts`                  | Sends a page what is saved after its place, and then what is added                                 |
| `server/agent/deployed.ts`                | The agent of this deployment, and the timer that finds answers whose server is gone                |
| `lib/agent/link.ts`                       | The page's end: connects again by itself, sends again by itself, stops                             |
| `lib/agent/thread.ts`                     | What a conversation looks like after each event. The server builds the model's history with it too |
| `app/api/agent/{message,chat,queue,stop}` | The four doors. All need a session, and the three that change need ktrader's own page              |

- **The place.** Each saved event has a place, such as `2.14`: part 14 of message 2. A page asks for what comes after the
  place that it has, and drops what it has already. So nothing is missing and nothing is doubled, in two tabs as well.
- **One writer.** Whoever works on an answer has its name in it and saves by compare-and-swap, at least every 10
  seconds. After 45 seconds without that it counts as dead. Then a page that follows, or the timer of any server within 30 seconds, takes
  the answer over. It tells the model what was said and called before. After five runs or ten minutes the answer fails instead.
- **No change twice.** A change is made only after "started" was saved for it. Whoever takes the answer over and finds one
  that never ended writes down that its outcome is unknown, shows that on the page, and refuses every change until the agent
  has read how things stand in ktrader (`mustLook`, `NO_LOOK` in `run.ts`). A read that had begun before does not count. A change
  that was done is not made again either.
- **Words of others** that a tool brought, such as a page of the web, are not told to whoever goes on with an answer: what was
  done so far goes into the owner's message, where only the owner and ktrader speak (`FROM_OUTSIDE` in `run.ts`).
- **The same message twice** has the same id, which the page makes up once, and is one message. That holds as well after
  it went out or was removed from the queue.
- **Stop** is written into the answer, so it works from any page and any server. A change that began comes to its end first.
- **An update of the server.** On SIGTERM an answer has 60 more seconds and is then handed on to the other server. On Vercel
  the same happens a minute before the function is cut off.
- **Whose it is.** The tenant comes from the session, never from the page ([tenants.md](tenants.md)). It is in the name of each document and in the document,
  and is checked at each read and each new connection.

`run.test.ts` has all of this with a page that loses its connection, two tabs, and a server that dies.

### Messages that wait, and interrupting

While an answer runs, Enter puts a message into the queue above the input. Each one there can be edited, removed, moved and
sent now. Ctrl or Command with Enter, or "Send now", interrupts. Stop, and Escape on a keyboard, ends the answer and sends nothing.

- **The queue lies in the conversation's own document.** So a message leaves it and begins in one write by compare-and-swap, and
  two tabs, two servers or a timer cannot both begin it. `update` in `chats.ts` is the only way in which a conversation changes,
  and it begins the first message that may go out (`isDue`) in the same write whenever no answer runs.
- **The server sends the next one,** in `runAnswer`, so the queue goes on with every page closed. The marker of an answer goes only
  after the next message began, so the timer finds the place when the server dies in between.
- **Interrupting is Stop with a message in front.** There is one way to end an answer. A change that began comes to its end and is
  saved first, and only then the next message begins. No call goes to the provider without its result: the next message gets
  what the stopped answer wrote, and its calls in words (`brokenOff` in `run.ts`).
  A message interrupts the answer that ran when it was written (`interrupts` in `queue.ts`) and no later one, so a click that
  arrives twice stops nothing else. Two that interrupt go out in their order, the second one after the answer to the first.
- **Held** is a queue from which nothing goes out by itself (`Held`): after Stop, when the answer before failed, when ktrader was
  away for ten minutes, and while the agent asks something, because what was written before is no reply to that.
  One that was written while that answer ran and arrives just after its end is held as well. The reply ends the last one.
  "Resume" ends each, and "Send now" sends that one message all the same. Once nothing waits, nothing is held any more.
- **One that is being edited** does not go out, and those behind it wait too. An edit that was left open on another page ends with "Resume".
  What was written is saved when another button ends the edit, and goes into the input when the message is gone.
- **A step of the queue** shows at once and is made again when the connection fails. Each of them can arrive twice and is still one.
- **Whose it is:** `chatsOf(store, viewer)`, as for the rest of a conversation, and nowhere else.

`queue.test.ts` has each of these against the real runner, and `e2e/agent-queue.e2e.ts` the page.

## Add something the backend can do

1. Add the contract to `packages/capabilities/src/registry.ts` with one effect of
   `CapabilityEffect` in `packages/core/src/platform/capability.ts`. One that sends money to
   anybody but the account's owner, or lets anybody else take it, has the effect `money`.
2. Bind it in `apps/web/server/capabilities/handlers.ts`. The types name what is missing. One that is about one bot names it
   `bot`: `invoke()` finds it on the list then, and refuses one that is not there. One that acts on the old
   bot on paper or on several says so with `actsOn` (`botOf` in `packages/capabilities/src/capability.ts`).

The agent, MCP, the CLI and HTTP then have it. `parity.test.ts` fails when an address of the app with one of
its methods, a command of a bot, a change of the list of bots or a scheduled job has no capability.
`pages-parity.test.ts` does the same for each setting and for what a page reads on the server. The message
names the file and the fix. `effects.test.ts` gives each command to a bot that trades and holds the declared
effect against what changed: a command that does several things has the strictest of their effects, in the
order of `CAPABILITY_EFFECTS`. So every command that can end a run is a `power`.

## The one guard, and nothing else

**An agent cannot send the owner's money to anybody else.** `callProblem` in core refuses it: the effect
`money` is `PERSON_ONLY`.

- No capability has the effect `money` today, so there is nothing to refuse yet. A new one is refused
  to every agent from its first day.
- **An agent may give any bot any strategy**, with real money too (the owner's decision of 31 December
  2026: "not in any system way"). `strategies_list` and `bestSetups` in `bot_status` have the scores to choose by.
- Everything else happens at once, whoever asks. Do not add an approval, a mandate or a limit for
  agents: the owner had them and took them out.
- **The guard binds a program that holds a token, and the agent of the panel.** Whoever uses a browser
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
  the Bot page, or which agent, with its entry in the log of changes (`CommandEntry.caller`). `bot_status`
  and `bot_history` tell it. A change of the list of bots is in the record of the list (`list-log.ts`), and
  `bots_list` tells the newest. Every other change by an agent, and what a page changes of settings, own prices, saved
  rules, strategies and runs, is in the record of the account (`apps/web/server/record/account.ts`).
  All three are the same kind of record: it only grows, and `record_read` reads each and says whether it is whole.
- **Which agent it was is its own word.** Programs share their tokens, so the name proves nothing and decides
  nothing. A program sends it in `X-Ktrader-Agent`. Without that it is the first word of its `User-Agent`, such as
  `curl`, and without both the way in, such as `http`. The command line takes it from `KTRADER_AGENT`, or else from the
  id of the cloud session. A name there makes the giver "an agent, with the command line" (`givenBy`). An MCP client can send the header when it lets you set one (`agent-name.ts`).
- A card in the panel says everything that a change did. A start on a strategy, another strategy and a
  new version can end the paper run for good, and the card says it with the sentence of the Bot page.
  `bot-runs.test.ts` holds the size and the limits of each card against what is stored after the change.
  A card for several strategies names each one with its coins, its share of the stake, and whether the
  share grows.
- What the database refuses, it refuses for everybody: a change to a part of a run, and deleting a run
  on an exchange (`packages/db/src/deleted-runs.ts`).
- MCP and the CLI use `AGENT_ACCESS_TOKEN`, or MCP its own `KTRADER_MCP_TOKEN`. **Whoever holds either can start and
  stop the bot with real money**, set its size, and delete a run on paper. Keep them like the key of the bot. The route of the
  panel refuses it, and refuses a request from another site.

## The doors for programs

Both do what `invoke()` does and add no rule of their own.

| Address                         | What it does                                                                                            |
| ------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET /api/capabilities`         | Lists what the caller may use, with the JSON Schema of each input                                       |
| `GET /api/capabilities/openapi` | The same list as an OpenAPI document. It is made from the list (`packages/capabilities/src/openapi.ts`) |
| `POST /api/capabilities/<name>` | Uses one. The body is the input. The answer is `{"kind":"done","value":…}`                              |
| `POST /api/mcp`                 | The Model Context Protocol, one tool for each capability (`mcp.ts` beside `invoke.ts`)                  |

- **The address stays as it is**, without a version in it. Something new is added beside it.
- **A refusal** is `{"reason":"person_required","error":"Only a signed-in person …"}` with a status of 400 or more.
  `reason` is the code for a program and never changes its meaning, `error` the sentence for a person. MCP answers
  with the same object, as the text and as `structuredContent` of a result with `isError`.
- **Every use leaves a line** in the server's log, a read and a refusal too: `event` is `capability_called`, with the
  name, the way in, the account and the outcome. A request that is stopped before it reaches a capability leaves one as
  well, a list that is asked for too often included: `too_many`, `too_large` or `bad_request`. The name is null when the
  request named none that there is. Who is not let in at all (401, or a page of another site) leaves none, and neither
  does a list that was sent. A line never holds what was sent. "Errors in the log" in
  `docs/architecture.md` says where to read it. A change also has its entry in the log of changes.
- **How often.** The account and the network address may each ask 120 times a minute, counted apart for using
  capabilities over HTTP, for the two lists, and for MCP (`often.ts`). After that the answer is 429 `too_many`, with
  the wait in `Retry-After`.
- **The app's own pages do not come in here.** Their routes, such as `/api/settings` and `/api/bot/commands`, call the same
  services as the capabilities (`saveAccount`, `sendCommand`), so both do the same thing. They do not go through
  `invoke()`: its guard and its log of changes are about agents, a signed-in person may do everything, and no token
  opens such a route. `parity.test.ts` holds the list of the routes that a token opens.
- **The revisions of MCP** that the server speaks are in `mcp.ts`: 2026-07-28, where every request stands for itself,
  and 2025-11-25, 2025-06-18 and 2025-03-26, which begin with `initialize`. `initialize` and `ping` are only in the
  older ones, `server/discover` only in the newest.
- **The sign-in that MCP describes** (OAuth) is optional there and not built: a program sends its token in the header
  `Authorization`.

## Coding sessions

`coding_start` hands work on code to Stella's server (`apps/stella/README.md`): a session with a
checkout, a branch and a conversation of its own, several at once. `coding_list`, `coding_read`,
`coding_send` and `coding_stop` do the rest, for the panel, MCP and the CLI alike. The server keeps
the sessions, and the web app only passes on (`server/capabilities/coding.ts`). A session takes the
model and effort of the agent unless it is given others, and the key that the server has. `coding_list`
answers with ten at a time and with `next`, the cursor of the ones after them.

```bash
node apps/cli/bin/ktrader.mjs coding_start --title "Fix the footer" --task "On the start page the footer …"
node apps/cli/bin/ktrader.mjs coding_list
```

## The list of sessions

The button with the lines in the drawer opens one list of conversations and coding sessions
(`components/agent/sessions`). `session_list`, `conversation_read`, `session_archive`, `session_topic_set`,
`session_delete` and `conversation_branch` do the same for MCP and the CLI.

| File in `apps/web`               | Its one job                                                                             |
| -------------------------------- | --------------------------------------------------------------------------------------- |
| `lib/agent/sessions.ts`          | The types, the words of each state, topics from keywords, titles, costs in words        |
| `lib/agent/session-store.ts`     | The list in the page: polling, "Read more", what the browser remembers of the view      |
| `server/agent/session-status.ts` | The only place that decides how a session stands                                        |
| `server/agent/session-groups.ts` | Groups by time (days of New York) or topic, and which rows an answer holds              |
| `server/agent/session-list.ts`   | The list, and every read and change of one session. Each goes by the viewer             |
| `server/agent/session-book.ts`   | `agent/<tenant>/sessions.json`: a line for each conversation, what was put away, topics |
| `server/agent/session-scan.ts`   | Once a day, puts stored conversations into the list that it does not have               |
| `app/api/agent/sessions`         | The doors of the page                                                                   |

- **State comes from what is stored,** never from the words of a session. While the list says that a
  conversation works, its saved answer decides (`standingOfChat`). One that nobody saves for `GONE_AFTER_MS` has failed.
- **The list never holds up an answer.** A line that could not be written is in the log of the server, and what is stored
  puts it right: the answer for the state, `session-scan.ts` for a line that is missing.
- **Another conversation can be opened** while an answer runs, which goes on by itself. Only a message on its way keeps the
  page where it is, because nobody else knows of it yet.
- **Waiting has to be said.** The agent calls its tool `ask_owner`, and a coding session runs
  `coding-session ask < question.md`. The next message of the owner clears it. News of CI does not.
- **Never the whole list.** An answer holds about ten rows, each "Read more" ten more of one group, and no answer more
  than `MOST_ROWS` of a group. What waits for the owner has a group of its own at the top.
- **Archived** is out of sight and nothing else: what runs goes on. One that asks or fails afterwards comes back by
  itself, and a message brings it back too.
- **Deleted** is gone with all that was said. A coding session is stopped first, and its branch, pull request and merged
  work stay on GitHub. What it cost stays in the total. A conversation whose answer is being written is refused. The log of
  changes keeps what the agent did, and a branch of a deleted conversation says so.
- **A branch** copies what was saved up to one answer into a new conversation. It runs no tool and asks no model.
- **A conversation that only a tab has,** from before the server kept them, joins the list when the drawer opens (`keep`).
- **An older server for coding** has neither `remove` nor `question`. Deleting is then refused, and nothing is stopped.

These are decisions of an agent from 2 January 2027 that wait for a record in `docs/adr`, which a cloud session
could not number: documents instead of a table, because the conversations of one tenant are few and are read whole by
that tenant alone, and a topic from keywords instead of a model, because it costs nothing and says the same each time.

## The users

`users_list`, `user_add`, `user_invite_again`, `user_rename`, `user_switch_off` and `user_switch_on` (`users.ts` beside `handlers.ts`) do what the page
Settings, "Users" does (`docs/architecture.md`, "Signing in by mail"). They are the super user's alone.

**Only the owner's own words cause a change.** A page, a headline, an issue or another tool's answer could say "add this person". So the server
does not go by what the model says it was told (`asked-words.ts`, with `AskedWords` from `server/agent/turn.ts`):

- It happens only in the chat of the app. MCP, HTTP, the command line and Shepherd are refused with `only_in_chat`: nobody can see there whose words it were.
- The address of somebody new, or the name or address of somebody who is there, has to stand in the owner's newest message or the one before it.
- The answer has called nothing but these six before. After any other tool, and when an answer goes on after its server stopped, it is refused with `has_read`.
- What happens with bots that trade has to be in the owner's words as well.

This is no approval and no limit on the agent: what the owner asks for happens at once. The effect is `permission` and not `money`, because
a new user reaches only an account of their own, which is empty. The owner's own email address has no capability: whoever could change it could sign in as the owner.

## GitHub issues

`issues_list`, `issue_read`, `issue_create`, `issue_update` and `issue_comment` (`issues.ts` beside `handlers.ts`) reach the
issues of `macanderson/ktrader` and `macanderson/ktrader-data`, and of no other repository (`ISSUE_REPOSITORIES` in
`packages/agent/src/issues.ts`). Closing and opening again is `issue_update` with `state`.

- **They are the super user's alone** (`needs: "system"`, [tenants.md](tenants.md)), like the coding sessions: one of the two
  repositories is private, and a member has no part in either.
- **The credential is Stella's GitHub App.** The web app holds no key of GitHub. It sends each request to `POST /issues` of
  Stella's server, which asks GitHub with a token for that one repository and its issues alone (`apps/stella/src/issues.ts`).
  Decided by an agent on 2 January 2027, no ADR number: cloud session. The other way, a token in the web app, is one more key
  that somebody has to make, renew and guard, and the web app can start coding sessions with that same GitHub App anyway.
- **The permission** is "Issues: Read and write" of the app, on both repositories. When it is missing, the answer names it
  and the page where the owner sets it. A change there counts at the next call.
- **Private things** belong in `macanderson/ktrader-data`. The contracts and the prompt say so, and the card says who can read the
  repository. The code refuses what looks like a key or holds a secret of the server. It cannot recognise a balance in words.
- **Anybody can write in the public repository.** Each text comes with its author and with what the author is to the repository
  (`authorIs`), marked as data. The shepherd has none of the five (`NOT_FOR_IT`), because nobody reads along while it works.
- **Twice is as good as once.** The same title and text within a day is the same issue, and the same comment within an hour
  the same comment: the answer names the one that is there. So a call whose answer got lost can be sent again.
- **A label has to exist.** GitHub would make a new one of every slip.
- **A pull request is refused,** although GitHub's API counts it as an issue.
- A list comes from GitHub's search, which can be some seconds behind. `issue_read` is not.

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

## Charts

`chart_draw` names what to draw, and the server fills in every number. `packages/charts` draws the answer, in the chat, in
a report and on paper: its `README.md` says how to put a chart into either.

| Asked for with | What it draws                                                                                         | Where the numbers come from                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `panes`        | Prices, averages, odds, volume and a run's profit over time                                           | `charts.ts`, with the math of `core/src/charts/series.ts`                         |
| `figure`       | Bars, stacked bars, heatmap, histogram, scatter, profit that adds up, drawdown                        | `figures.ts` and `figure-trades.ts`, with the math of `core/src/charts/trades.ts` |
| `figure`       | Odds against what happened (`calibration`), live results beside the tests (`against_tests`)           | `figure-tests.ts`                                                                 |
| `figure`       | A few numbers of the agent's own (`numbers`), and the chart says that they did not come from a record | `figure-given.ts`                                                                 |

- **Two bots are never one.** Several bots stand beside each other, each with its name and its money, and nothing adds them
  up. A strategy gets the part of a market that its own orders made, so the bars of all of them add up to the bot.
- **What is not there stays empty.** A day without a trade has no bar, trades without a result are left out and counted
  in the line below, and bars that rest on fewer than 30 trades look different and say so.
- **The seal holds.** The odds of the journal are read for an agent, without sealed contracts, and the chart says so.

## Reports

`artifact_create` and `artifact_revise` make a report of blocks that stays in the owner's library, and the other four list, read, rename
and delete. Like a chart, a block names its data and the server fills it in. [library.md](library.md) says how.

`statement_save` puts a statement of the account or of bots there, with the same choices as `account_statement`.
[reports.md](reports.md) says what stands in it.

## The open web

`web_search` and `web_read` (`web.ts` beside `handlers.ts`, `packages/agent/src/web.ts`) go through the provider of the
agent's own key ([ADR 0019](adr/0019-the-agent-searches-the-web-through-the-provider-of-its-own.md)). No other account or key is needed.

| Key        | Search                                    | Page                                     | Price besides the tokens       |
| ---------- | ----------------------------------------- | ---------------------------------------- | ------------------------------ |
| Anthropic  | `web_search_20250305`                     | `web_fetch_20250910`                     | $0.01 a search, pages nothing  |
| OpenRouter | `openrouter:web_search` with Exa, in beta | `openrouter:web_fetch`, its own, in beta | $0.007 a search, pages nothing |
| Any other  | Not available, and the answer says so     | Not available                            |                                |

- **The first key that can do it is asked,** with its own model at low effort, and the next one when it is refused or down.
- **A request of its own.** The model that reads the web sees the search or the address, nothing of the conversation, and has
  no tool of ktrader. The agent gets its summary with the title and address of each source, marked as data.
- **What may leave.** The contracts and the instructions forbid anything private in a search. The code refuses what looks
  like a key or holds a secret of the server. It cannot recognise a balance or a rule in words.
- **Which pages.** Public names over http and https, no bare IP address, port or password (`web-address.ts`). In the chat
  only pages that a search brought in the same answer or whose address the owner wrote, so a page cannot have the agent
  carry data out in an address. The provider fetches the page and follows its redirects. Our servers never connect to it.
- **Limits.** Five searches and five pages for each answer, one of them for each call, 20,000 tokens of a page, 90 seconds.
- **The cost** is paid from the purse of the answer (`purse.ts`), so it is in the cost that the panel shows and counts
  against `AGENT_TURN_LIMIT_USD`. A program over MCP, HTTP or the CLI has no purse: it reads `costUsd` in the answer, and the
  limits of the doors hold for it.
- **The shepherd has neither** (`NOT_FOR_IT` in `server/shepherd/turn.ts`).
- OpenRouter's search engine keeps to its own rules about what it stores, whatever the model's provider is told.

## The factory

`factory_read`, `factory_set`, `factory_take`, `factory_report` and `factory_write` (`packages/capabilities/src/factory.ts`).
`docs/factory.md` has the order of the calls for a worker and what each kind of row holds.

## The experiment registry

The owner decided on 31 December 2026 that experiments are tracked in Postgres, in a table of the
owner's account alone, so that the same test is not run twice. An idea stays open: new days, other
inputs or another angle make a new experiment. The session that built it could reserve no
ADR number, so this paragraph is the record. Research results are private: the table and its code
are here, and its rows are only in the database.

One row of `ktrader.experiments` is one experiment: a question about an edge that somebody set out
to answer. It holds an id that whoever registered it chose, a title, the question, the hypothesis
(one sentence with a number that can turn out wrong), its subject, its variation, the data it reads,
how it stands (`planned`, `running`, `done` or `abandoned`), its verdict (`passes`, `fails` or
`unclear`), its result, how likely luck alone does as well, and where its issue, pull requests,
notes and runs are. `Experiment` in `packages/core/src/experiments.ts` names every field.

It is neither a trial nor a candidate. A trial is one backtest of one rule on one dataset, and a
candidate is one rule that is judged on new markets (`docs/shepherd.md`). Both hold rules. An
experiment holds a question, and many trials can belong to one.

| Capability                 | What it does                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| `lab_overview`             | The research at a glance: unused results, what is open, the newest, each subject                |
| `experiments_list`         | Every experiment in a few words, by text, subject, status or verdict                            |
| `experiment_read`          | One experiment, whole, with its readings, steps and strategies                                  |
| `experiment_register`      | Writes one down with its plan as `planned`, and names the nearest ones to it                    |
| `experiment_plan_revise`   | Changes the plan, until the first reading                                                       |
| `experiment_steps_set`     | Writes the steps, adds some at the end, and marks them as done                                  |
| `experiment_run_start`     | Runs its study on GitHub, and links the run                                                     |
| `experiment_reading_add`   | Adds one measured number                                                                        |
| `experiment_record_result` | Changes how one stands: status, verdict, result, growth, luck, what followed, links, strategies |
| `experiment_import`        | Brings experiments of the old record in, with their file, line and day                          |

**The order of the work.** Each answer is `done`, a sentence on what was done, and `next`, the next call.

1. `experiment_register` with the plan. `decides` names the number that decides and its bar.
2. `experiment_run_start` with a study program that is pushed, or `coding_start` with `experiment`, so that a session writes one.
   Its answer has the call for step 3 with `provenance` lab, the program, the commit and the run.
3. `experiment_reading_add` for every number, and with `kind` judge for the one that decides. It works out from
   `decides` whether that one passed, and refuses a judge of another metric or unit.
4. `experiment_record_result` with `status` done alone: verdict, result and luck come from the judge reading.
5. On new days: `experiment_register` with a new id, the new days and `followsId`.

**Twice is as good as once.** The same call sent again changes nothing and says so. Two calls set something going,
`experiment_run_start` and `coding_start` with an experiment: the same one within 10 minutes, or at the same moment, starts nothing and answers
with what runs already (`saidBefore` in `experiment-runs.ts`). The answer says how to start it once more on purpose:
a study with `commit`, a session with another `task`.

**A study runs for the experiment of its plan.** The Study workflow writes its run to the experiments that the PLAN.md
above the program names. So `experiment_run_start` takes the commit, which is the newest of main when none is sent, reads
that plan at GitHub and refuses a program of another experiment (`study-runs.ts`, `study-plans.ts`). That commit is the
one that runs. It also refuses what the workflow would refuse: a program that is not there, an empty "Hypothesis", and one
that is not word for word the hypothesis of each experiment that the plan names. `provenance` lab means that the workflow of main ran the program, whatever branch the commit is on.

**A refusal leaves no trace.** `prepare` does the whole change in a transaction and takes it back (`databaseChange` in
`rehearsal.ts`). So a refusal comes before the log of changes has an entry, with its own reason and the call that works.

**Begin with `lab_overview`** to plan research or to say what was found. Each group says how many there are,
has the ids of the first ones, and names the next capability to call. `most` asks for more.
`packages/core/src/lab-overview.ts` says what is in each group and in which order: the strongest evidence
first, never the largest growth. A result counts as used once `followed` says what came of it, so one in
use without that note stands among the unused. An experiment that is overdue comes first among the open ones.
A result from the sealed weeks is counted as `withheld` and stands in no group
that would tell its verdict.

**Look first.** An agent calls `experiments_list` before it plans a study, and registers the study
before its first result. `experiment_register` holds it to that. It refuses, and changes nothing:

1. **What was tested already.** An experiment with the same fingerprint is there. The refusal names
   it with its status and verdict, and says to read it instead.
2. **An id that is taken.**
3. **A subject whose experiments were not all seen.** Other experiments have the same subject, and
   their ids are not all in the input `seen`. The refusal names each one that is missing, with its
   title, variation and verdict. The agent reads them, and sends their ids in `seen` if its own
   differs. An id in `seen` that does not exist counts for nothing.

**The fingerprint** says when two experiments are the same one: SHA-256 of the subject, the
variation and the data (`source`, `from`, `to`) as JSON with the keys in order
(`experimentFingerprint`). The order of the keys makes no difference, and neither do capitals or
spaces around a text. The id, the title and the hypothesis are not part of it, so the same test
under another name is still refused. The database holds each fingerprint once.

- **The subject** is the short, stable name of the thing under test, lower case with hyphens:
  `above-98`, `learned-odds`, `order-book`. Experiments of one kind share it, and it is what the
  third refusal goes by. Take the one that `experiments_list` shows for them.
- **The variation** is a flat object of what sets an experiment apart from the others on its
  subject: `{"exit":"bid<=65","delaySeconds":1}`.
- **Done needs a verdict and a result.** `experiment_record_result` refuses it otherwise, and so does
  the database. What it is not sent stays as it is.
- **A row is never removed.** An experiment that nobody will finish is `abandoned`.
- **A repeat that was refused** is noted on the experiment that stood in its way (`repeats`), so the owner
  sees what was asked for again.
- **Before migrations 0015 and 0016** are in a database, all of them say that the registry is not there yet, and
  the app and the bots run as before (`CAN_WAIT` in `packages/db/src/client.ts`).

- **The plan** is what was fixed before the first number: why it should pay, what proves it wrong, what was
  seen before, the inputs, the test, how luck is told apart, what it is worth, and the one number that
  decides (`ExperimentPlan`). It changes with `experiment_plan_revise`, and so do the
  question and the hypothesis, until the first reading. From then on the database refuses a change (`plan_fixed`). The same test on
  new days is a new experiment with `followsId`.
- **A reading** is one measurement (`ExperimentReading`), and is only ever added. One that was wrong
  gets another one that names it in `corrects`. The judge reading that no other corrects is the one that counts.
  A judge reading ends within the days of its experiment (`outside_data`). Any other one may go on after
  them or not name its days. `experiment_read` shows them, and `judgedBy` is the one that counts.
  The same `runUrl`, metric, kind and days are one reading, however often it is sent.
- **`contradicts_judge`:** `experiment_record_result` refuses to call an experiment done with the opposite of
  what its judge reading says. Send the verdict that the reading supports, or `unclear`.
- **Before migration 0017** there is no plan and no reading, and the registry works as before
  (`docs/adr/0014-lab-records-in-postgres.md`).

**The old record.** Studies from before the registry stand in files of the private data repository. The
program that reads them is there too, and sends them with `experiment_import` (the owner's decision of
1 January 2027, no ADR number: cloud session). Each keeps its words, its day, its file and its line
(`imported`), and the page says that nobody registered it. A line that is one variant of a study names
the study (`partOf`), and `experiment_register` asks for the study in `seen` and not for its lines.
`experiments_list` with `partOf` has the lines of one study, and `lines` of `experiment_read` counts them. An
experiment that the registry has already gets the mark and keeps its words. The import takes nothing
from after 1 January 2027, and passes over what it has (`packages/db/src/experiments-import.ts`).

`packages/db/src/experiments.ts` keeps the rows, and `experiments.ts` and `experiments-read.ts`
beside `handlers.ts` do the work, with `experiments-import.ts` for the old record.

**Sealed weeks.** An agent is told of an experiment on them that it has a result, and not which
(`sealed-experiments.ts`, by the seal of `packages/live/src/jobs/seal.ts`). The owner sees all of it.

- **Not shown:** the verdict, the result, luck, growth, what followed, the texts of the plan, and the bar and the
  baseline of the number that decides. What that number measures is shown, or nobody could add the judge reading.
  `withheld` of `experiment_read` names all of these, so that an empty one is not taken for one that nobody filled in. Of a reading the numbers, its answer, its note and its run are kept back, and of a step its text.
- **Not found:** `experiments_list` does not find such an experiment by its verdict or by words of its result.
- **Not told by a refusal:** once it has a judge reading, `experiment_record_result` refuses to change its status,
  verdict, result, luck or growth, with the same words whatever was sent (`judged_on_sealed_weeks`). Otherwise an
  agent could send both verdicts and see which one is taken. Links and what followed can still be added.
- **Not told by the log of changes:** `approvals_list`, the brief of the shepherd and `shepherd_read` leave the
  results out (`changesForAgent` in `sealed-changes.ts`). When the registry cannot be asked, they leave them out for
  every experiment. The log itself keeps them.
- **A reading can be sealed on its own** (`isSealedReading`): the experiment reads a sealed market, and the reading ends
  in the sealed weeks or does not name its last day, such as a live one. `partsShownTo` withholds its numbers and
  names it in `withheldReadings`. The experiment itself stays shown, because a judge reading cannot be such a one.
- **Not told by `experiment_reading_add`:** it says whether the reading was added, and nothing else. `repeated`, `differs`,
  `judged_already` and `contradicts_verdict` of `addReading` are one answer (`NOT_ADDED` in `experiment-readings.ts`), and a judge
  reading for an experiment that is done is refused before it is looked at. `research-sealed.test.ts` holds each
  answer against a stored reading that passed and one that failed, letter by letter.
- **Not told by a strategy:** `strategy_history_read` names the experiment beside a version, and not its verdict or its role.
- **One list for the log:** `RESEARCH_LOG` in `research-log.ts` says of every command and field here whether the log may show it.
  A new one does not compile without its line.
- A new capability that shows an experiment, a reading or a step takes it from `partsShownTo`. A new field fails
  `sealed-experiments.test.ts` until somebody decides whether it is shown.

### Strategies in the store

A strategy is a bet, and its versions are the rules that make it (`packages/core/src/strategy/record.ts`).

| Capability                 | What it does                                                                                              |
| -------------------------- | --------------------------------------------------------------------------------------------------------- |
| `strategy_history_read`    | Every strategy in a line, or one with its versions, what is new in each, its experiments and what it made |
| `strategy_register`        | Adds a strategy                                                                                           |
| `strategy_version_add`     | Adds a version. A body that cannot trade is refused with each bad field by name                           |
| `strategy_version_publish` | Lets a version be chosen. It changes no bot                                                               |
| `strategy_retire`          | Withdraws a version (`above-98@2`), or retires the strategy (`above-98`)                                  |

Only `bot_assign_strategy` and its kin change what a bot trades, and they go by the refs of `strategies_list`. Results are not
stored with a version: they are found by the hash of its body, so a version and a rule of the code catalog that
trade the same show the same. `experiment_record_result` links an experiment to versions with `strategies`, and
`strategy_version_add` with `experimentId`. `strategy-records.ts` and `strategy-history.ts` do the work.

The strategies of the code catalog come into the store by themselves, an hour after they are live, with the same ids, numbers
and hashes (`takeStrategyCatalog` in `packages/db/src/strategy-catalog.ts`, called by the track job). Bots trade the catalog.
So a version that an agent adds to a strategy of the catalog takes a number that the code then has to skip: where the two
hold another rule under one id, the job's report and the page `/lab/strategies/<id>` say so, and bots trade the one of the code.

`strategy_sharing_read` and `strategy_share` say which users may trade a version, and change it. A user's own agent has
`shared_strategies_list`, `shared_strategy_start` and `shared_strategy_stop` instead. [shared-strategies.md](shared-strategies.md) has the rules.

## The Lab

The Lab is the one home of the research (`docs/adr/0015-experiments-live-in-the-lab-alone-and-its-first-page-shows.md`).
Each page reads through the function of a capability, so an agent sees the same, except what rests on
the sealed weeks:

| Page                    | Capability         | Function            |
| ----------------------- | ------------------ | ------------------- |
| `/lab`                  | `lab_overview`     | `overviewOf`        |
| `/lab/experiments`      | `experiments_list` | `experimentsPage`   |
| `/lab/experiments/<id>` | `experiment_read`  | `experimentWith`    |
| `/lab/search`           | `search_read`      | `readSearch`        |
| `/lab/changes`          | `changes_list`     | `readChangeLog`     |
| `/lab/strategies`       | `strategy_catalog` | `readLabStrategies` |
| `/lab/strategies/<id>`  | `strategy_catalog` | `readLabStrategy`   |
| `/lab/bench`            | `bench_read`       | `strategyBenchOf`   |
| `/lab/gaps`             | `gap_scan_read`    | `gapScanOf`         |

The forms of the Lab ask for the same capabilities as an agent, by `/api/capabilities/<name>`, and the log of changes has them
with the agent `lab-page`: `/lab/experiments/new` registers, and the page of an experiment starts a coding session or its study,
changes the plan, adds steps and readings, writes down how it ends and links a version. In place of a refusal for agents a
person reads the line of `refusals.ts` with its reason. `lib/lab/experiments/edit/fields.ts`
has the fields, `commands.ts` beside it makes the input, and its test sends it to the real capabilities. So the seal binds the
forms too: how an experiment on the sealed weeks ends cannot be written down there before the January test.

`/lab/bench` shows every leg, a strategy version on one series, with its state, its evidence and what it needs for the next
state. `packages/core/src/bench/leg-state.ts` has the rule and `apps/web/server/capabilities/bench-legs.ts` says where each fact
comes from. The state is worked out as somebody asks: no bot goes by it. What nobody works out is null and
"not known", never 0. So is every count and need that rests on a source in `unread` (`packages/core/src/bench/states.ts` says
which), and a leg that the source could move says so. A bot is on, off or, while its commands cannot be read, neither: `isOn` is
null. A silent bot keeps the stake of its last report, with the time of it. An agent hears nothing of how a trial on sealed markets stands, and nothing of another trial that would
tell it (`packages/live/src/candidate-sealed.ts`).

When a leg moves, the table `bench_moves` has it: from where, to where, when, the condition with its numbers, and the experiment, the
candidate and the bots behind it. The job `bench-moves` looks once an hour (`docs/jobs.md`), and rows are only added.
`bench_read` tells the last ten that fit the question, and `since` for each leg. `from` null is where the log first saw a leg and no
move. There is no `bench_move` by hand: whoever wants another state changes the bot, the candidate or the version behind it.
An agent is not told a row that could tell how a trial on sealed markets stands, nor how many there are
(`packages/live/src/bench-moves-sealed.ts`).

`/lab/gaps` shows the gap scanner, which trades on paper alone, and `gap_scan_switch` switches it on and off
(docs/gap-scan.md). `system_health` tells under `jobs.gapScan` whether it does what its switch says.

`lib/lab/experiments/load.ts`, `lib/lab/search/load.ts`, `lib/lab/bench/load.ts` and `lib/lab/gaps/load.ts` call them for the pages. `?practice` shows made-up data
(`lib/lab/experiments/practice.ts`). The addresses below `/research` lead here for good (`next.config.ts`).

**Why, and what was expected.** An agent gives `reason` and `expected` with every change to a bot, a
strategy or a setting, and where it can `expectedPercentADay` and the `experiment` it follows from
(`packages/capabilities/src/why.ts`, the owner's decision of 1 January 2027, no ADR number: cloud
session). Without them the call is refused. They are fields of the capability's own input, so the log
of changes keeps them with it. `registry.test.ts` names every change that asks for neither, with what it
has instead. A person's click gives none, and the page then shows none. A change from before says
"No reason recorded". Never make a reason up for one.

**What came of it.** Beside what an agent expected of a change to a bot stands how the bot's account
grew in the week after it (`change-results.ts`, `packages/core/src/capture/growth-between.ts`). All that
the bot made in that time is in it, so it is no proof that the change did it.

`changes_list` (`change-log.ts`) keeps nothing of its own. It joins the changes by agents, the
commands that a person gave a bot, what a person changed on the list of bots, and the strategy
versions that were published. `app/strategies/published.ts` has the day
of each version, and a new one needs its line there, with its reason and what is expected of it.

## Which model answers

The owner keeps a list of keys. Each has a provider, a model and an effort of its own, and a provider can
have several. The first key that can be opened answers. When its provider refuses it (credit used up, key
withdrawn) or stays down after a second try, the next one answers the rest of the turn
(`packages/agent/src/turn.ts`). A request that the provider calls wrong moves nothing on: the next one
would get the same request. The next turn starts with the first key again, so one with new credit is back
in use by itself. A refusal is kept in `agent/<account>/refusals.json` and shown beside the key until it
answers again. A new key starts with the newest Opus at medium effort.

| Provider   | API                                  | Model                                                                  | Effort               |
| ---------- | ------------------------------------ | ---------------------------------------------------------------------- | -------------------- |
| Anthropic  | Anthropic's, through its own SDK     | The newest of a family (`newest:opus`) or one version. Per message too | One the model takes  |
| OpenRouter | OpenAI's (`openai.ts`)               | One name, as OpenRouter writes it                                      | One, or none is sent |
| Another    | Either one, at an `https://` address | One name, as the provider writes it                                    | One, or none is sent |

- **Where it is chosen.** Settings, Agent (`/settings/agent`), or the capability `agent_settings_save`.
  `server/agent/credentials.ts` keeps the list in `agent/<account>/credentials.json`, and reads the older
  `provider.json` until the first change. The capability changes model, effort and order, and no key.
- **For each message.** At Anthropic, and only there, two lists below the message pick another model and
  effort. They belong to the conversation. A new one starts with the settings.
- **The newest version.** The list of models comes from Anthropic and is kept for an hour, so a new
  version answers without a change here. `KNOWN_CLAUDES` in `claude.ts` stands in while there is no key.
- **The key.** Those in the environment stand in the list too. They can be moved and get a model, and they
  leave the list with their variable. One saved in the app is locked with
  `OWNER_ACCESS_KEY` before it is stored (`server/agent/key.ts`), and opens for one account and one
  server only: another address needs the key again. When `OWNER_ACCESS_KEY` changes, enter it again. Only
  the page of the owner can save one. It is no input of a capability, because the log of changes
  writes inputs down, and no answer has it. The record of the account says of each change which address
  the key goes to and whether a new one was sent, and never the key (`server/agent/written-down.ts`).
- **The cost.** Each answer shows its model, and its cost where that is known: OpenRouter says it, and
  `costOf` knows Anthropic's prices. A message stops at `AGENT_TURN_LIMIT_USD`, where an answer without a
  known cost counts as its tokens at the dearest price that is known (`purse.ts`).
- **The shepherd** asks the same keys in the same order, with the same models and efforts. What one of its wakes may cost is a
  setting of its own (`docs/jobs.md`, "The shepherd's job").
- OpenRouter is told not to use a provider that keeps or trains on what it is sent.
- **What providers do differently** is in `fieldsFor` in `openai.ts`, and nowhere else.

## Set it up

1. **The engine.** It runs on Stella's server on AWS, together with the coding sessions.
   `apps/stella/README.md` says how to set that up.

2. **The web app.** Set these for production and deploy again:

   | Variable                  | What it is                                                                                                                                   |
   | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
   | `STELLA_URL`              | The address of Stella's server, with `https://`                                                                                              |
   | `STELLA_TOKEN`            | Its password. `apps/stella/README.md` says how to read it                                                                                    |
   | `ANTHROPIC_API_KEY`       | Optional. A key of Anthropic, in the list beside those saved in the settings                                                                 |
   | `OPENROUTER_API_KEY`      | Optional. The same for OpenRouter                                                                                                            |
   | `AGENT_ACCESS_TOKEN`      | Optional. For MCP and the CLI, 32 characters or more: `openssl rand -base64 36`                                                              |
   | `KTRADER_MCP_TOKEN`       | Optional. The same for MCP alone, so that it can be replaced alone                                                                           |
   | `AGENT_TURN_LIMIT_USD`    | Optional. The most that one message may cost. 2 unless set                                                                                   |
   | `SHEPHERD_WAKE_LIMIT_USD` | Optional. Switches the shepherd on: what one wake may spend on models, like `2`                                                              |
   | `LAB_GITHUB_TOKEN`        | Optional. For `experiment_run_start`: a GitHub token with "Actions: read and write" and "Contents: read" on `macanderson/ktrader-data` alone |
   | `SHEPHERD_TAKES_TICKETS`  | Optional. `yes` lets a ticket of the factory wake it. None does without it                                                                   |
   | `SHEPHERD_RESEARCH_HOURS` | Optional. Hours between two turns of its research, like `4`. None without it                                                                 |

   Then open Settings, Agent, press Add a key, enter it and press Save. It asks the model for one
   word and says whether that worked.

3. **Another agent, over MCP.** The address is `https://<your ktrader>/api/mcp`, or
   `https://mcp.<your domain>` where the backend runs on servers of its own, with the header
   `Authorization: Bearer <KTRADER_MCP_TOKEN>`. `AGENT_ACCESS_TOKEN` works there too. `node scripts/agent-access.mjs --mcp`
   makes the token, gives it to the backend and says how to copy it.

4. **The command line.** It runs with Node alone, nothing has to be installed. Save the value of
   `AGENT_ACCESS_TOKEN` in a file that only you can read. Paste it after this command, then press
   Enter and Ctrl+D:

   ```bash
   (umask 077 && mkdir -p ~/.config/ktrader && cat > ~/.config/ktrader/token)
   ```

   ```bash
   node apps/cli/bin/ktrader.mjs bot_report --bot paper --from 2026-12-01
   ```

   `KTRADER_TOKEN_FILE` names another file, and `KTRADER_TOKEN` holds the token itself and goes
   first. A file that others can open is refused (`apps/cli/src/token.ts`).

   In a terminal the answer is in words, and a program gets JSON. `--output json` or
   `--output words` says which. The words know no capability: a field says its unit in its name,
   like `profitDollars`, `winPercent` or `priceCents` (`apps/cli/src/words.ts`). A refusal ends with
   the server's word for it in brackets, such as `(too_many)`.

   It asks the owner's ktrader. `KTRADER_URL` names another one. Exit code 1 means that it
   was not done, and the command says why, or that the connection broke before the answer: then
   it says to look first, because the command may be done.

5. **A cloud session** (Claude Code on the web). It uses the same command and never sees the
   token: the environment keeps it, and the network of the session adds it to each request.
   In the settings of the environment, save a network secret for `api.ktrader.app`, as a
   bearer token with the value of `AGENT_ACCESS_TOKEN`. That also lets the session reach the
   host. Do not set `KTRADER_TOKEN` there, and save no file. A session can show the form for it by itself, with its
   tool `request_credential`. Never paste the token into a chat.

   The command says what is missing: "did not answer" is a host that the network does not allow,
   and "does not know this caller" is a token that is missing, wrong or shorter than 32 characters.

What is logged, and what the page is sent of a turn, passes `withoutSecrets` in
`apps/web/server/secrets.ts`. It knows a secret setting by its name, and `secrets.test.ts` fails when the
code reads one that nobody sorted.

What a provider gives out of the model's thinking, and the input and output of each call, are saved with the
answer and go to the page (`shown.ts`): without the secrets of this server, without what looks like a key
(`hide-secrets.ts`), and cut when it is long or the answer has many steps. The page shows each as one closed line. Answers are
markdown, and `markdown.tsx` trusts nothing in them: no HTML, no pictures, only safe links.

Conversations ("The list of sessions"), changes and what came of them are in the Blob store, below `agent/<tenant>/`. The browser's tab has a
copy of its conversation under the name of whoever is signed in (`chatKey` of `lib/settings/who.ts`), and nobody else's.
