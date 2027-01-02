---
status: accepted
date: 2027-01-02
decided-by: the owner (that it searches), the agent and its session (how)
supersedes: none
superseded-by: none
reservation: c16e140119db70511693336cc3f745ec61965ac0
---

# ADR 0019: The agent searches the web through the provider of its own key

## Context

The agent in the app could search arXiv and nothing else outside ktrader. The owner asked on 1 January 2027 that it can
search the web and read a page, if possible without a new account or key. The agent can trade with real money, so text
from the web must not be able to steer it, and nothing private may leave in a search.

Anthropic and OpenRouter both search and read pages on their own servers, for the key that is there already.

## Decision

`web_search` and `web_read` are two capabilities. Each call is a request of its own to the provider of the agent's key,
with the provider's web tool and nothing else: no conversation and no tool of ktrader. The agent gets a summary with
the title and address of each source. One answer in the chat may search five times and read five pages, and pays for
them from its own limit. It opens only pages that a search brought or that the owner named. The shepherd has neither.

## Options considered

- The provider's tool beside ktrader's own tools, in the conversation itself. It is one request fewer, but the model that reads
  a page then holds the owner's data and every tool, and the provider would run searches that ktrader cannot check or count first.
- Fetching pages from our own servers. They would have to be kept away from the private network, through redirects and name
  lookups too, and it still brings no search.
- A search service with a key of its own. It needs another account and another bill.

## Consequences

- No new account, key or service. A search costs $0.01 at Anthropic and $0.007 at OpenRouter, besides the tokens.
- A key of any other provider cannot search, and the answer says so.
- OpenRouter's web tools are in beta and may change.
- Text from the web stays data. A summary can still carry a false claim or a trick, so the instructions say so as well.
- A new agent that works without the owner looking on gets these two only by a decision of its own.
