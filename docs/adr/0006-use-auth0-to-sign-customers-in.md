---
status: accepted
date: 2026-12-29
decided-by: the owner
supersedes: none
superseded-by: none
reservation: 904a7b63fe170729a46b1cdf077ffb8e40efbae1
---

# ADR 0006: Use Auth0 to sign customers in

## Context

ktrader serves its owner today. It is becoming a product that many customers pay for,
so customers will need a way to sign in. None is built yet.

On 28 December 2026 the owner chose Better Auth, with its tables in the ktrader
Postgres database. That was decision D5 in `docs/platform.md`. On 29 December 2026
the owner said that Auth0, with Postgres hosted by Neon, "is already decided as the
step 1 infra". The two did not fit together. Asked which one the plan should name, the
owner answered: "Auth0".

The database already has the tables `users`, `accounts` and `members`. A customer's
rows belong to an account, and Postgres refuses them to every other account.

## Decision

Customers sign in with Auth0. This replaces Better Auth in decision D5.

Users, accounts and members stay in the ktrader Postgres database on Neon, in the
tables that are there. ktrader adds no second table of users.

Auth0 answers who somebody is. What an account may use is still decided by `isAllowed`
in `packages/core/src/platform/access.ts` alone.

This decides which service is used. It does not start the work on sign-in for customers,
which the owner has put on hold.

## Options considered

- **Better Auth, with its tables in the ktrader Postgres database.** The choice of 28
  December 2026. The owner replaced it and gave no reason in writing.
- **A new table `auth.users`.** The owner suggested one in case it helps to keep the
  design open for many customers. The table `users` in the schema `ktrader` already has
  that place, and two tables of users could disagree.

## Consequences

- Sign-in depends on a service outside ktrader. While Auth0 is down, customers may not
  be able to sign in.
- Auth0 holds what customers sign in with, so it has to be named wherever ktrader tells
  customers who handles their data.
- Before the build, somebody has to check which Auth0 plan has passkeys, two-step
  sign-in and a way to end one session, and what it costs. Nobody has checked this yet.
- The build has to say how a person at Auth0 is matched to one row in `users`.
- The packages `better-auth` and `@better-auth/passkey` are listed, and no code uses them.
  They go when sign-in is built.
