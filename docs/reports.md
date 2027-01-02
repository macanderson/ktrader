# Reports: the ktrader account statement

The Reports page (`/reports`), its PDF, its files for a spreadsheet and the capabilities `account_statement` and
`statement_save` show one thing: the statement of a period for whoever asks. All of them read it with `readStatement`
in `apps/web/app/reports/load.ts`, and `statementOf` in `packages/core/src/records/statement.ts` does every sum.

It is called "ktrader account statement". ktrader prepares it from Kalshi's records. It is no document of Kalshi and no
tax form, and its last lines say so. No account number is in it.

## Whose statement

| Money   | Without a choice of bots                                | With one                                                                     |
| ------- | ------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `real`  | The whole account at Kalshi                             | The trades of these bots. No balance: the bots share one                     |
| `paper` | The main paper bot (`MAIN_PAPER_BOT`), and nothing else | The chosen bots, each an account of its own, never set off against the other |

Real money and paper are never in one statement: a bot with the other kind of money is refused (`wrong_bots`). A statement of paper says "Paper account, simulated trades" on every
page (`mark` of an `Artifact`) and in every row of a file. Trades that no bot made are a group of their own.

## The two choices, and the default

The owner decided on 2 January 2027: a statement is made **without the trades placed by hand and
without balances, so that only profit shows**, unless it is asked for otherwise.
`STATEMENT_DEFAULT` in `statement.ts` is that decision, and the page, the PDF and the capability
all begin with it.

| Choice                           | Off (the default)                                                    | On                                                                                           |
| -------------------------------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Trades placed by hand (`manual`) | Only what ktrader's bots traded counts. It says how many it left out | Every order of the account counts, and each line says who placed it                          |
| Balances (`balances`)            | Profit alone. No amount of cash is in the answer, not only hidden    | Balance at the start and the end, deposits, withdrawals, credits, and every line of the cash |

Without `balances` the statement holds no deposit, no withdrawal and no balance at all
(`cash` and `ledger` are null, and a confirmation has no balance), so a PDF that is passed on
cannot show them by accident.

## What an agent does not see

The owner's page shows the owner everything. An agent gets no line of a market of the sealed weeks (`docs/jobs.md`, "The
sealed weeks"): `account_statement` leaves out its trades, confirmations, open contracts and lines of the cash, and then
also the balance after every other line, which would give them away. The answer says so under `sealed`. The sums hold
those trades, as `bot_report` does. A statement in the library is whole, for the owner. Its tables name the market of
each row (`rowsOf` of an `ArtifactBlock`), and `artifact_read` leaves out the same rows. Put no statement of sealed days
where agents read, such as a repository: over a short period its sums tell how single markets ended.

## Where the numbers come from

**Real money**: Kalshi's own lists, read with the tenant's own read key (`readKeyOf`) and GET alone:

| What                             | Kalshi's address                                 | Reader in `packages/kalshi/src/account-ledger.ts` |
| -------------------------------- | ------------------------------------------------ | ------------------------------------------------- |
| Fills                            | `/portfolio/fills`, `/historical/fills`          | `readFillsEver`                                   |
| What markets paid                | `/portfolio/settlements`                         | `readSettlementsEver`                             |
| Deposits                         | `/portfolio/deposits`                            | `readTransfers`                                   |
| Withdrawals                      | `/portfolio/withdrawals`                         | `readTransfers`                                   |
| Credits                          | `/portfolio/credit_history`                      | `readCredits`                                     |
| Moves between subaccounts        | `/portfolio/subaccounts/transfers`               | `readSubaccountMoves`                             |
| Moves between Kalshi's exchanges | `/portfolio/intra_exchange_instance_transfers`   | `readExchangeMoves`                               |
| Who placed an order              | `/portfolio/orders`, `/historical/orders`        | `readOrderNamesEver`                              |
| Cash now                         | `/portfolio/subaccounts/balances`                | `readAllCash` in `account-record.ts`              |
| What an open contract was worth  | The candles of the market, and the market itself | `readMarks` in `apps/web/app/reports/marks.ts`    |

Credits and both lists of moves may fail: the statement then names the list and Kalshi's status. Kalshi has no list of
interest. ktrader's own record adds which bot and which strategy placed an order (`names.ts`), and what the tests had
promised.

**Moves.** Kalshi keeps the cash of its prediction markets in several parts and that of its futures apart. A move between
two parts of the prediction markets changes no balance here. One to or from the futures does, and it is in no other list.

**The cash has to stand still.** A market that pays while the lists are read is in one of them and not in the cash. So the
cash is read before and after, and the lists again when it moved.

**The day of a payment** is the one on which it was applied (`finalized_ts`), when the cash moved. A bank transfer is asked
for days before. One that is still on its way, failed or came back has only the moment at which it was asked for.

**Kept.** Kalshi takes old rows out of its lists. The job `statements` therefore keeps what is new every hour
(`docs/jobs.md`), and a statement reads what is kept together with what Kalshi says now.

**Entered.** What no list has, such as interest, can be entered on the page under "Cash", from a CSV file
(`day,kind,amount,note`) or with `statement_entries_add`. Such a line says "Entered by hand". It has a day and no time: where
the cash changed by the same amount on that day and no line says why, it stands there. Each line of the cash
carries its source: Kalshi, ktrader, entered by hand, or worked out.

**Paper**: the fills that ktrader booked, the play money of the bot's settings, and the cash that the bot names
(`paper.ts`). When the settings do not say when an account began, that line is marked as worked out.

`apps/web/app/reports/ledger.ts` puts them together. The ledger is kept in the process for one
minute, so a change of the days or of a choice asks Kalshi nothing.

## The PDF, the files and the library

`statementReport` in `apps/web/app/reports/report.ts` puts the statement into the blocks of a report, and the one template of ktrader
lays it out (`packages/reports`) with a cover page and a table of contents. "Save to library" and `statement_save` keep the same
blocks in the library, with the newest 1,000 lines of each list, and nothing changes them later. `csv.ts` writes every
trade and every line of the cash, with the order ids in full.

## Rules of the count

- **A trade** is one market with all of its orders. It counts on the New York day of its last
  fill and has a profit once the market has a result, as on every other page. Profit is after
  fees.
- **A confirmation** is one fill, as Kalshi reports it: time, order, side, contracts, price, fee,
  and whether it made or took.
- **A bot's order** is one of which ktrader booked a fill, or one that carries a client order
  id: a program gives one, and an order typed at Kalshi has none. The lists of orders are read
  only when a fill is neither. When even they do not name an order, the statement cannot tell,
  says so (`tellsManual` is false) and leaves nothing out.
- **Two profits of one bot.** The profit of a statement counts a whole trade on the New York day of its last fill, from
  Kalshi's fills and results. A bot books a fee when it buys and the result when the market ends, and its total carries
  what the same New York day brought before the run began. So a trade over midnight, or one before the run on the same
  day, makes the two differ for that day. The statement is the one to check against Kalshi.
- **The balance and the profit** are two things. The balance moves with payments and with every trade of the account, also
  those that no bot made. The profit of a period does not change when money is paid in or taken out.
- **What a number means** stands once, in `METRICS` of `packages/core/src/records/statement-performance.ts`. The page shows
  it behind an icon, and the PDF as its last table. Sharpe, Sortino and the time-weighted return need 30 days from the
  first trade to the last. With fewer the statement says "Too few days".
- **Balances** are worked out backwards from the cash that the account holds now, line by line,
  over all exchanges and subaccounts together. Only a transfer that arrived moves cash. What
  the lists do not explain is a line of its own, "Unexplained difference" (`unexplained`), in the period in which it came
  up, as far as the kept looks at the cash tell. It is never spread over other lines.
- **Fees** are on the fills alone. A settlement's `fee_cost` repeats the fees of its market's
  fills and is not read: counted, every fee is in the cash twice.
- **A deposit** arrives less its fee (`depositFees`). Kalshi does not document this. It is how
  the rebuilt cash of an account with many card deposits came out at zero wherever the account
  was empty. No withdrawal with a fee was seen, so that fee is shown and not taken off. When an
  account shows otherwise, `unexplained` says by how much.
- **Against the period before**: each number to watch is held against the same number of days
  right before the period (`pulseOf` in `packages/core/src/records/pulse.ts`). A period that
  begins with the account has nothing to be held against.

## Files

| Path                                                               | What it does                                                         |
| ------------------------------------------------------------------ | -------------------------------------------------------------------- |
| `packages/core/src/records/statement.ts`                           | The statement of a period from a ledger                              |
| `packages/core/src/records/statement-trades.ts`, `-performance.ts` | Each trade, what was open, and every number about the trades         |
| `packages/core/src/records/statement-cash.ts`                      | Every line that moved cash, with the balance after it                |
| `packages/core/src/records/pulse.ts`                               | The numbers to watch, their lines and their verdicts                 |
| `packages/db/src/statement-kept.ts`, `statement-rows.ts`           | The kept history of a tenant, and what ktrader booked                |
| `apps/web/app/reports/`                                            | Reading, the address, the words, the time frames, the PDF, the files |
| `apps/web/app/api/reports/`                                        | The statement as JSON, `pdf/`, `csv/`, `save/`, and `entries/`       |
| `apps/web/server/statements.ts`, `statement-job.ts`                | Keeping one in the library, entered lines, and the job               |
| `apps/web/components/views/reports.tsx`                            | The page. Its parts are in `apps/web/components/reports/`            |
| `apps/web/server/capabilities/statement.ts`                        | `account_statement`, `statement_save` and the entered lines          |
| `apps/web/e2e/reports-samples.ts`                                  | Made-up ledgers for a look without an account                        |

## A look without an account

Start the web app with `KTRADER_SAMPLE_RECORDS=1` and set the cookie `ktrader-sample` to
`reports-account` (or `reports-empty`). `KTRADER_PDF_OUT=<folder> pnpm --filter web exec vitest run
app/reports/pdf.test.ts` writes the PDFs of the made-up ledgers, one of real money and one of paper, to look at.
