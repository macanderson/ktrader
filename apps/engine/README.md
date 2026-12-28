# The engine

Reads the markets once for everybody, runs every contract type and publishes
boards and signals. It holds a read-only Kalshi key and cannot place an order.
This version checks its settings and ends.

| Setting                                   | What it is                                                                                                                         |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                            | The address of the Postgres database                                                                                               |
| `VALKEY_URL`                              | The address of the Valkey server, without a password: `rediss://host:6379`. `redis://` works for a server on the same machine only |
| `VALKEY_AUTH_TOKEN`                       | The password of the Valkey server. Not needed for a server on the same machine                                                     |
| `KALSHI_API_KEY_ID`, `KALSHI_PRIVATE_KEY` | A read-only Kalshi key                                                                                                             |
| `CONTRACT_PACKAGES`                       | The packages of contract types to run, with commas between them. See [packages/contracts](../../packages/contracts/README.md)      |

When a setting or a package is missing, the engine lists all of them and ends
with code 78, before it connects to anything.

Build the image from the root of the repository:

```bash
docker build -f apps/engine/deploy/Dockerfile -t ktrader-engine .
```
