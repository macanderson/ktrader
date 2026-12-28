# The stream

Sends each customer the boards and signals that the customer may see. It never
loads a model or a strategy. This version checks its settings and ends.

| Setting                   | What it is                                                                                                                         |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`            | The address of the Postgres database                                                                                               |
| `VALKEY_URL`              | The address of the Valkey server, without a password: `rediss://host:6379`. `redis://` works for a server on the same machine only |
| `VALKEY_AUTH_TOKEN`       | The password of the Valkey server. Not needed for a server on the same machine                                                     |
| `STREAM_TOKEN_PUBLIC_KEY` | The public half of the web app's Ed25519 key for tokens, in PEM form                                                               |
| `STREAM_PORT`             | The port to listen on. 8080 when it is left out                                                                                    |

When a setting is missing, the stream lists all of them and ends with code 78,
before it connects to anything.

Build the image from the root of the repository:

```bash
docker build -f apps/stream/deploy/Dockerfile -t ktrader-stream .
```
