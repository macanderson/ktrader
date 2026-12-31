/** The store that the bot shares with the web app. Every program of the bot opens it here. */
import {
  DocumentsSettingError,
  type DocumentStore,
  openDocuments,
} from "@ktrader/db"

import { ConfigError } from "./config"
import type { Env } from "./config"

/**
 * Never the store in memory: a bot that forgets its books would trade twice.
 *
 * @throws ConfigError when no lasting store is set up, or `DOCUMENTS_BUCKET` is set wrongly.
 */
export function openLastingDocuments(
  env: Env,
  open: (env: Env) => DocumentStore = openDocuments
): DocumentStore {
  const store = openOrRefuse(env, open)
  if (store.kind === "memory")
    throw new ConfigError(
      "The bot has nowhere to keep its books and to read its commands from. Set BLOB_READ_WRITE_TOKEN to the token of the web app's Blob store, or DOCUMENTS_BUCKET and AWS_REGION to the S3 bucket that the web app keeps its documents in."
    )
  return store
}

function openOrRefuse(
  env: Env,
  open: (env: Env) => DocumentStore
): DocumentStore {
  try {
    return open(env)
  } catch (error) {
    if (error instanceof DocumentsSettingError)
      throw new ConfigError(error.message)
    throw error
  }
}
