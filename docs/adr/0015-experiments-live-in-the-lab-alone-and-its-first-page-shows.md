---
status: accepted
date: 2027-01-01
decided-by: the owner
supersedes: none
superseded-by: none
reservation: 5159122651e62b248e5abce9706518fa16f6d10f
---

# ADR 0015: Experiments live in the Lab alone, and its first page shows results

## Context

The experiments had two homes: the Research pages and the Lab showed the same registry at two addresses,
with an option in the code for each. Both only listed it, newest first. With hundreds of rows
nobody could see from a list what had held up, what was still open, or whether anything had come of a
result. An agent had to read page after page to answer the same.

## Decision

The owner decided on 1 January 2027 that experiments live only in the Lab, that there is a page that shows
research results, and that the whole is optimized for agents.

- `/lab` shows results. Experiments, changes, strategies and odds are tabs beside it. The old addresses below
  `/research` redirect for good and keep their query.
- The first page answers in this order: what held up and is not used yet, what runs or waits and until
  when, the newest results, and how the questions of each subject ended.
- One pure function, `labOverview` in `packages/core/src/lab-overview.ts`, works out all of it. The page and the
  capability `lab_overview` both answer with it. The agent's answer is short, has the ids, and names the next
  capability to call.
- The strongest evidence comes first: measured by the lab, then registered before its result, then the
  old record. Within each, the lowest share of luck, then the most days. The size of a growth plays no part.
  Luck told in words is shown and not compared, so such a result stands below those with a share.
- A line of an old study is no question of its own, so it is counted with its study.
- What the seal keeps from an agent is withheld before anything is counted or put in order.

## Options considered

- **The largest growth first.** Among hundreds of results the largest one is most often luck.
- **Two homes that share their code.** Every link, word and test then has to say which one it means.
- **Counts by SQL.** The order and the groups would stand in a query that the page's practice data and the tests of
  `packages/core` cannot use. The query reads a few short fields of each row instead, and nothing of it
  goes to the browser but the lines that are shown.
- **Leaving a sealed result out of the overview.** Then an agent would take the subject for one that nobody tried.

## Consequences

- A new page of research is a tab of the Lab, and reads with the function of a capability.
- A change to a group or its order is made once, and changes what the owner and the agents see.
- `experiments.followed` decides whether a result counts as used. A result that is used and does not say so
  stands at the top until somebody writes it down.
- The overview reads every row of an account on each request. That holds for thousands of rows. With many
  more it needs counts of its own.
