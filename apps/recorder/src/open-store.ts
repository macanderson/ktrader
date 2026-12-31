/**
 * The settings that say where the two copies go. Apart from `stores.ts`, so that
 * the web app, which uses the stores, does not carry the client for S3.
 */
import { resolve } from "node:path"

import { S3Client } from "@aws-sdk/client-s3"
import { blobStore, memoryStore } from "@ktrader/db/blob"

import { s3Files } from "./s3"
import { documentFiles, folderFiles } from "./stores"
import type { FileStore } from "./stores"

/** The setting was not understood. The message says what to write instead. */
export class StoreSettingError extends Error {
  override readonly name = "StoreSettingError"
}

/**
 * Reads `RECORDER_PRIMARY` or `RECORDER_SECOND_COPY`: "folder:/mnt/recordings",
 * "blob" or "s3:bucket/folder". "memory" keeps nothing and is for trying things
 * out. Null for "none", which only the second copy may be.
 */
export function openStore(
  setting: string | undefined,
  variable: string,
  env: Record<string, string | undefined>
): FileStore | null {
  const value = setting?.trim() ?? ""
  const how = `Set ${variable} to "folder:/a/mounted/disk", to "blob" or to "s3:bucket/folder".`
  if (value === "")
    throw new StoreSettingError(`${variable} is not set. ${how}`)
  if (value === "none") return null
  if (value === "memory") return documentFiles(memoryStore())
  if (value === "blob") {
    if (!env.BLOB_READ_WRITE_TOKEN && !env.BLOB_STORE_ID)
      throw new StoreSettingError(
        `${variable} is "blob", but BLOB_READ_WRITE_TOKEN is not set. Copy the token of the private Blob store from the Vercel project.`
      )
    return documentFiles(blobStore())
  }
  if (/^s3:(?!\/)/.test(value)) return openS3(value, variable, env)
  const folder = /^folder:(.+)$/.exec(value)?.[1]
  if (folder === undefined || !folder.startsWith("/"))
    throw new StoreSettingError(
      `${variable} is ${JSON.stringify(value)}, which is not a place to keep files. ${how} The folder must be a full path.`
    )
  // One place, one name: without a slash at the end.
  return folderFiles(resolve(folder))
}

/** A bucket's name, and the folder inside it, which may be left out. */
const S3_PLACE =
  /^s3:([a-z0-9][a-z0-9.-]{1,61}[a-z0-9])(?:\/([A-Za-z0-9_][\w.-]*(?:\/[A-Za-z0-9_][\w.-]*)*))?\/?$/

/** Keys are never a setting of the recorder: on a server in AWS they come from the server's role. */
function openS3(
  value: string,
  variable: string,
  env: Record<string, string | undefined>
): FileStore {
  const [, bucket, folder = ""] = S3_PLACE.exec(value) ?? []
  if (bucket === undefined)
    throw new StoreSettingError(
      `${variable} is ${JSON.stringify(value)}, which is not a place in S3. Write it like "s3:my-bucket" or "s3:my-bucket/folder".`
    )
  const region = env.AWS_REGION?.trim() ?? ""
  if (region === "")
    throw new StoreSettingError(
      `${variable} is in S3, but AWS_REGION is not set. Set it to the region of the bucket, such as us-east-2.`
    )
  return s3Files(new S3Client({ region }), bucket, folder)
}
