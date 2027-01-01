# `lake ask`: a question to the lake from anywhere

`lake ask "<sql>"` sends one question to the lake's ClickHouse and prints the answer. ClickHouse listens on
its own machine only, and that machine has no open port, so the question goes through AWS Session Manager.
`../README.md` has the command, what to know before the first question, and ten questions to start from.
This page is for whoever changes it, and for when it fails.

| File                  | Holds                                                                             |
| --------------------- | --------------------------------------------------------------------------------- |
| `lake`                | The command. Packs the question, starts the session, unpacks the answer           |
| `answer.sh`           | Runs on the server: picks the login, asks ClickHouse, packs the answer            |
| `session.json.tpl`    | The document of Session Manager that runs `answer.sh`. One for each login         |
| `sealed.tsv`          | The series whose rows are kept shut, each with its source. The loader sorts by it |
| `sealed-examples.tsv` | Made-up tickers and moments, each with whether it is sealed. A case for each line |
| `ask.test.mjs`        | The proof, on a ClickHouse of its own. `made-up-aws.mjs` stands in for AWS in it  |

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
2. `answer.sh` runs ClickHouse's own client as the login, with the purpose as `log_comment` and a limit that
   lets it write no file (`INTO OUTFILE` fails). The door (`../door`) decides which rows come back.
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
A held table gives `author` no error, only no rows for days inside the hold.
`FORMAT <name>` at the end of a question is refused with 64: ClickHouse's client would drop it without a
word, because it is always started with a format here. Say `--format <name>`.

## What a cloud session needs

- The AWS CLI and its Session Manager plugin (`aws` and `session-manager-plugin` on the path).
- A role with one of the two policies, and `AWS_REGION` when the lake is not in `us-east-2`.
- The plugin ends a session as soon as its input ends, and a cloud session's input is closed. `lake` gives
  it an input that stays open. `lake ask - <file` reads the question from its own input before that.

## Sealed rows

`sealed.tsv` is the exact list, with the plan behind each line. A row is sealed when

- its market's series, the ticker up to the first `-`, is a line of the list, or begins with a line that
  ends in `*`, **and**
- the moment that the row tells of is at or after the line's `from`: `ts_ms` when the source sent one, and
  otherwise `recv_ns`.

A row that names no market is sealed with its stream, a Polymarket row with the Kalshi market that `match`
pairs it with, and a `ref_*` or `life` row with its market. The loader (`apps/lake`) sorts sealed rows into
`v1-sealed/` and the database `lake_sealed`, where neither `author` nor `judge` has any right. It has to
give the answers of `sealed-examples.tsv`: read that file in its test, as `ask.test.mjs` does.

A line is taken out by the pull request that names the result of its test, never by a date. A new line also
moves what is loaded already. Judgment calls of the first list, for whoever reviews it:

- `KXBTC*`: the plan of the sealed weeks names "contracts on Bitcoin's price" in words and not by series, so
  every series that begins so is shut from 6 December 2026. Wider than needed is the safe side.
- `KXCRYPTOLEAD15M` has Bitcoin as one leg, and the same plan found its rows among those to keep shut.
- Months that one study keeps for its own one look are no line: other studies and the app's backtest read
  them, and the study's plan guards them.

## Test

```bash
CLICKHOUSE=<path of the program> node --test apps/lake/ask/ask.test.mjs   # 40 seconds, made-up rows only
```

It converts the made-up frames of `../testdata` with `../sql`, copies them under every ticker of
`sealed-examples.tsv`, sorts them by `sealed.tsv`, opens `../door` and then asks through `lake`,
`made-up-aws.mjs`, the document and `answer.sh`, as `author` and as `judge`. `DOOR=<path>` tries another
`door.sh`: see the test fail once with one that grants `lake_sealed`. `terraform/live/lake/tests/boot.sh`
runs the document's command on a machine as `install.sh` leaves it, with the real users and passwords.

No test starts a session of the real Session Manager: the server is applied by a later package. Then ask
once as each role and once as a role with neither policy, and compare `lake_log.reads`.
