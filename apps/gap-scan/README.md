# The gap scanner

Looks for groups of Kalshi contracts that cost less than they have to pay, and tries them on paper. It
cannot place an order. `docs/gap-scan.md` has how it works, how it runs and how to add a relation.

```bash
pnpm --filter gap-scan survey   # what is traded and not declared yet
pnpm --filter gap-scan past     # settled groups against what they paid
pnpm --filter gap-scan load     # what it takes of a machine, from recorded messages
pnpm --filter gap-scan start    # the scanner. It wants KALSHI_API_KEY_ID, KALSHI_PRIVATE_KEY and a document store
```

`src/main.ts` follows the switch, `src/scan.ts` is one watch, and `src/rules/families.ts` is the declared list.
