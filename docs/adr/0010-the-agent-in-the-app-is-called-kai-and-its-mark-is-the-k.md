---
status: superseded
date: 2026-12-31
decided-by: the owner
supersedes: none
superseded-by: 0017
reservation: 5e1ad316e35d1461bfed8418778fc5b88fd83d52
---

# ADR 0010: The agent in the app is called kAI and its mark is the k with a bolt

## Context

The button that opens the agent and the head of its panel carried the mark and the name of Stella.
Stella is Oxagen's brand and runs the loop behind the agent. The owner found that the mark does not
fit the app.

## Decision

The agent is called kAI in the app, and its mark is the k of the logo with a bolt of lightning for its
arm (`KaiMark` and `KaiName` in `packages/ui/src/kit/brand.tsx`). The owner on 31 December 2026: "it
might make sense to use the k icon symbol with some sort of a wizard/wand/thunderbolt vibe? or just
call it kAI". The mark and the name take up both.

## Options considered

- **A k with a wand or a spark.** At 20 pixels the spark is a speck. A spark also stands for any AI.
- **The mark changed and the name kept.** The button would open a panel with another brand on it.

## Consequences

- Nothing a person sees in the agent's panel names Stella, errors included. The server, its settings and the code keep
  the name, because they are about that program.
- The k of kAI is the mark, so the mark never stands beside the written name.
- The bolt is mint. It is part of a logo, which is the one exception to "mint means money".
