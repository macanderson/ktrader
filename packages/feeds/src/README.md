# `@ktrader/feeds`

Bitcoin prices from public exchanges, the index estimate, news and the calendar.

There is no index file. Import each part by its path, as in `@ktrader/feeds/index-estimate`.

| Part                                                             | Where it runs                                                                                                               |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `news/poll`, `calendar/load`                                     | On a server. Most offices do not let a browser read them. Nothing in the code refuses a browser, so check before you import |
| `exchanges/watch`, `index-estimate`, `history`, `calendar/event` | Anywhere, the browser's worker included                                                                                     |
