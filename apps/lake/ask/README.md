# `lake ask`: a question to the lake from anywhere

`lake ask "<sql>"` sends one question to the lake's ClickHouse and prints the answer. ClickHouse listens on
its own machine only, and that machine has no open port, so the question goes through AWS Session Manager.
`../README.md` has the command, what to know before the first question, and eleven questions to start from.
This page is for whoever changes it, and for when it fails.

| File                       | Holds                                                                               |
| -------------------------- | ----------------------------------------------------------------------------------- |
| `lake`                     | The command. Packs the question, starts the session, unpacks the answer             |
| `answer.sh`                | Runs on the server: picks the login, asks ClickHouse, packs the answer              |
| `session.json.tpl`         | The document of Session Manager that runs `answer.sh`. One for each login           |
| `sealed-list.sh`           | Is a file such a list? For `answer.sh` and for the scripts of `terraform/live/lake` |
| `made-up-sealed.tsv`       | A made-up list of sealed series, in the form of the real one, which is not here     |
| `made-up-sealed-cases.tsv` | Made-up tickers and moments, each with whether that list seals it                   |
| `ask.test.mjs`             | The proof, on a ClickHouse of its own. `made-up-aws.mjs` stands in for AWS in it    |

## Who asks as which login

**Decision of 1 January 2027** (the session that built it, for the contract of the lanes: "Which login a
caller has follows from the role on AWS that it comes with, never from a word in its command"). No ADR
number: cloud session.

- There is one document for each login: `ktrader-lake-ask-author` and `ktrader-lake-ask-judge`. A document
  runs one fixed command, `answer.sh` as the user `lake-author` or `lake-judge` of the machine, and takes
  nothing but the packed request.
- IAM says which document a role may start: `terraform/live/lake/ask.tf` has a policy for each, and
  `terraform/live/lake/README.md`, "Who may ask", says how a role gets one. A policy allows no session
  without its document, so no shell.
- On the machine `/etc/ktrader/login/author` can be read by `lake-author` alone and `judge` by `lake-judge`
  alone. `answer.sh` asks with the password that its user can read: `author` first, then `judge`, never
  `loader`. So even a changed `answer.sh` could not ask as another login.
- `lake` tries the document of `author`, and that of `judge` only when AWS refuses the first. A role that may
  start both reads as `author`. There is no option that names a login.
- On the server itself `sudo lake ask` asks as `author`, without AWS.

What was not chosen: one document whose user comes from the tag `SSMSessionRunAs` of the role (the login
would hang on a tag, which whoever may tag a role or a session can set), and a port forwarded to ClickHouse
(the caller would then need a password, which is the "word in its command" again).

## How a question travels

1. `lake` packs the question, the purpose, the format, the database and each parameter in base64, with dots
   between: `1.<question>.<purpose>.<format>.<database>[.<name>=<value>]...`. Session Manager pastes a
   parameter into a command of the shell as text, so the document allows letters of base64 and dots only
   (`allowedPattern`), and `answer.sh` checks the same form again.
2. `answer.sh` hands the question to ClickHouse's HTTP interface as the login, with the purpose as
   `log_comment`. The server alone reads it, and the door (`../door`) decides which rows come back.
   **Never through ClickHouse's own client** (decision of 1 January 2027, no ADR number: cloud session): that
   is a program for a person at the machine, with options, commands and clauses of its own, and it does them
   as the machine's user, who reaches more than the login does. Over HTTP none of them means anything: a
   question that begins with one is refused as no SQL, and `INTO OUTFILE` makes no file. `curl` carries the
   question and is given no word of the asker's: each lies in a file.
   A question whose asker is gone is ended (`cancel_http_readonly_queries_on_client_close` in the door).
3. The answer comes back between `-----BEGIN LAKE ANSWER-----` and `-----END LAKE ANSWER-----`: a line
   `status <n>` and the answer in gzip and base64. A session prints lines of its own and may cut an answer
   off: `lake` gives an answer only when both marks are there, and never half of one.

An answer is 268,435,456 bytes at most before packing (`LAKE_ASK_MAX_BYTES` on the server). It all goes
through the session's text channel, which is slow for much more than some MB: ask for sums, or for Parquet.

| Exit | Means                                                                                       |
| ---- | ------------------------------------------------------------------------------------------- |
| 0    | The answer is on the output, or in the file of `--parquet`                                  |
| 1    | ClickHouse refused or failed. Its message is on the error output, and nothing on the output |
| 2    | No whole answer came: no right to ask, no machine, a session that broke                     |
| 64   | The command was wrong: no purpose, an option that is not there. Nothing was sent            |

`ACCESS_DENIED` with exit 1 is the door: a sealed row, a function such as `s3()`, or the log.
Exit 1 is also an answer that is too large, and a server without its list of sealed series ("Sealed rows"):
the message says which.
A held table gives `author` no error, only no rows for days inside the hold.
`FORMAT <name>` at the end of a question is refused with 64: an answer has one format, and `--format <name>`
names it. Two statements in one question are refused by ClickHouse (`Multi-statements are not allowed`).

## What a cloud session needs

- The AWS CLI and its Session Manager plugin (`aws` and `session-manager-plugin` on the path).
- The role `ktrader-lake-author` (`aws sts assume-role`, `terraform/live/lake/README.md`, "Who may ask"), and `AWS_REGION` when the lake is not in `us-east-2`.
- The plugin ends a session as soon as its input ends, and a cloud session's input is closed. `lake` gives
  it an input that stays open. `lake ask - <file` reads the question from its own input before that.

## Sealed rows

Which series are kept shut, from when, and which plan says so, is a fact of `macanderson/ktrader-data`. The
list is `notes/platform/all-data/sealed.tsv` there, and no line of it stands in this repository, a pull
request of it or a log (decision of 1 January 2027 in the contract of the lanes, no ADR number: cloud
session). Every program that sorts or hands out rows gets the list as a file at run time and refuses to run
without one: no list is never "nothing is sealed".

- **On the lake's server** the list is `/etc/ktrader/sealed.tsv`, or what `LAKE_SEALED` names. How it gets there:
  `terraform/live/lake/README.md`, "The list of sealed series". `answer.sh`
  answers nobody when that file is missing, names no series or has a wrong line. It sorts no row by the
  list: the loader did, and the door holds the sealed database shut. But a machine without the list was
  told of nothing to keep shut. A wrong line is named by its number and never by its text.
- **A cloud session names no list for `lake ask`.** The server's copy is the one that counts.
- **Here** everything is made up: `made-up-sealed.tsv` has the list's form, with tabs between the columns
  and `#` before a comment, and `made-up-sealed-cases.tsv` a case for each line.

```
series	from	opens_when	source
KXMADEUP15M	2028-03-01T00:00:00Z	<what opens it>	<who says so>
KXMADEUPB*	2028-03-01T00:00:00Z	<what opens it>	<who says so>
```

A row is sealed when

- its market's series, the ticker up to the first `-`, is a line of the list, or begins with a line that
  ends in `*`, **and**
- the moment that the row tells of is at or after the line's `from` (UTC, to the second, with `Z`): `ts_ms`
  when the source sent one, and otherwise `recv_ns`.

A row that names no market is sealed with its stream, a Polymarket row with the Kalshi market that `match`
pairs it with, and a `ref_*` or `life` row with its market. The loader (`apps/lake`) sorts sealed rows into
`v1-sealed/` and the database `lake_sealed`, where neither `author` nor `judge` has any right. It has to
give the answers of `made-up-sealed-cases.tsv` for `made-up-sealed.tsv`: read both in its test, as
`ask.test.mjs` does.

A line is taken out by the pull request that names the result of its test, never by a date. A new line also
moves what is loaded already.

## Test

```bash
CLICKHOUSE=<path of the program> node --test apps/lake/ask/ask.test.mjs   # 1 minute, made-up rows only
```

It converts the made-up frames of `../testdata` with `../sql`, copies them under every ticker of
`made-up-sealed-cases.tsv`, sorts them by `made-up-sealed.tsv`, opens `../door` and then asks through
`lake`, `made-up-aws.mjs`, the document and `answer.sh`, as `author` and as `judge`. `DOOR=<path>` tries
another `door.sh`: see the test fail once with one that grants `lake_sealed`.
`terraform/live/lake/tests/boot.sh` runs the document's command on a machine as `install.sh` leaves it, with
the real users and passwords.

`LAKE_SEALED=<list> LAKE_SEALED_CASES=<cases>` runs the same proof on another list, so on the real one with
cases of its own. Only where the output stays private: a failure prints tickers. The test also fails when a
file of this folder or `../README.md` names a series that does not begin with `KXMADEUP`.

No test starts a session of the real Session Manager: the server is applied by a later package. Then ask
once as each role and once as a role with neither policy, and compare `lake_log.reads`.
