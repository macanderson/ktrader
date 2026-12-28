# Lane F: the recorder

Files: `apps/recorder/**` (new).

Kalshi does not publish past order books, so an always-on process records them: every order book change and every trade
of the 15-minute and hourly crypto contracts, the official index each second, and the best prices on Kraken and Bitstamp,
each with Kalshi's time and the arrival time. One compressed file per contract family and hour, two copies in private
storage, a full book and a gap marker after every lost connection, a nightly check against Kalshi's minute prices and
results, and the newest four weeks sealed. Never Coinbase, Gemini, Crypto.com or Bullish.
