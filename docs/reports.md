# Reports: the statement of the account at Kalshi

The Reports page (`/reports`), its PDF and the capability `account_statement` show one thing: the
statement of the account at Kalshi of whoever asks for a period. All three read it with `readStatement`
in `apps/web/app/reports/load.ts`, and `statementOf` in `packages/core/src/records/statement.ts`
does every sum.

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

## Where the numbers come from

Kalshi's own lists, read with the read key of the deployment (`KALSHI_API_KEY_ID`,
`KALSHI_PRIVATE_KEY`), never ktrader's record of its bots:

| What                | Kalshi's address                          | Reader in `packages/kalshi/src/account-ledger.ts` |
| ------------------- | ----------------------------------------- | ------------------------------------------------- |
| Fills               | `/portfolio/fills`, `/historical/fills`   | `readFillsEver`                                   |
| What markets paid   | `/portfolio/settlements`                  | `readSettlementsEver`                             |
| Deposits            | `/portfolio/deposits`                     | `readTransfers`                                   |
| Withdrawals         | `/portfolio/withdrawals`                  | `readTransfers`                                   |
| Credits             | `/portfolio/credit_history`               | `readCredits`                                     |
| Who placed an order | `/portfolio/orders`, `/historical/orders` | `readOrderNamesEver`                              |
| Cash now            | `/portfolio/subaccounts/balances`         | `readAllCash` in `account-record.ts`              |

`apps/web/app/reports/ledger.ts` puts them together. The ledger is kept in the process for one
minute, so a change of the days or of a choice asks Kalshi nothing.

## The PDF

`statementReport` in `apps/web/app/reports/pdf.ts` puts the statement into the blocks of a report, and the one template of ktrader
lays it out (`packages/reports`). A statement of 3 pages or more has a cover page and a table of contents.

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
- **Balances** are worked out backwards from the cash that the account holds now, line by line,
  over all exchanges and subaccounts together. Only a transfer that arrived moves cash. What
  the lists do not explain of today's cash is shown as one amount (`unexplained`) and is in
  every balance, so a gap in Kalshi's lists shows as a number and not as a wrong balance.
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

| Path                                          | What it does                                              |
| --------------------------------------------- | --------------------------------------------------------- |
| `packages/core/src/records/statement.ts`      | The statement of a period from a ledger                   |
| `packages/core/src/records/statement-cash.ts` | Every line that moved cash, with the balance after it     |
| `packages/core/src/records/pulse.ts`          | The numbers to watch, their lines and their verdicts      |
| `apps/web/app/reports/`                       | Reading, the address, the words, the time frames, the PDF |
| `apps/web/app/api/reports/statement/`         | The statement as JSON, and under `pdf/` as a PDF          |
| `apps/web/components/views/reports.tsx`       | The page. Its parts are in `apps/web/components/reports/` |
| `apps/web/server/capabilities/statement.ts`   | `account_statement`                                       |
| `apps/web/e2e/reports-samples.ts`             | A made-up ledger for a look without an account            |

## A look without an account

Start the web app with `KTRADER_SAMPLE_RECORDS=1` and set the cookie `ktrader-sample` to
`reports-account` (or `reports-empty`). `KTRADER_PDF_OUT=<file> pnpm --filter web exec vitest run
app/reports/pdf.test.ts` writes the PDF of the made-up ledger to look at.
