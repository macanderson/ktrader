---
status: accepted
date: 2027-01-01
decided-by: the owner
supersedes: 0010
superseded-by: none
reservation: 12e78a7ae809c456e0ffb5412fb893184e2f4aca
---

# ADR 0017: The agent in the app is called K Agent and its mark is the k of the logo

## Context

ADR 0010 called the agent kAI and gave it a mark of its own, a k with a bolt. The owner on 1 January
2027: "get rid of kai you are K Agent".

## Decision

The agent in the app is called K Agent, written exactly so, and its mark is the k of the logo
(`BrandMark` in `packages/ui/src/kit/brand.tsx`). The mark stands beside the name. The header of the
panel holds the mark, the name and the controls, and no sentence about what the agent can do.

The agent's answers and the box for a message are white with dark text in both themes (`paper` in
`packages/ui/src/styles/globals.css`). The owner asked for white.

## Options considered

- Calling it Shepherd, as one with the agent that wakes by itself. The owner asked for this first and
  then took it back. The shepherd keeps its own name.
- Keeping the bolt as the mark. It is a second logo beside the first, and it belongs to the old name.

## Consequences

- `.github/checks/repository.test.mjs` fails when the old name comes back. Decisions and records from
  before keep it, and the prompt names it to forbid it.
- What is inside `paper` takes the light colours, and the `dark:` variant does not apply there.
