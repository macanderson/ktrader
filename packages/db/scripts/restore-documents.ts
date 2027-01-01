/**
 * Brings documents in the S3 bucket back to how they were at a moment. The bucket keeps what was
 * overwritten or deleted for `KEPT_DAYS` (terraform/live/data/buckets.tf). docs/restore.md says
 * what to stop first, and which documents belong together.
 *
 *   DOCUMENTS_BUCKET=<name> AWS_REGION=us-east-2 pnpm --filter @ktrader/db exec \
 *     tsx scripts/restore-documents.ts '2027-01-15T12:00:00Z' <name or prefix>... [--do]
 *
 * Without `--do` it only says what it would do. It needs a login that may read old versions: the
 * roles of the servers may not. Nothing is lost by it: what it replaces or removes becomes an older
 * version in its turn, so a later moment brings that back. Running it twice does no harm.
 */
import { realpathSync } from "node:fs"
import { fileURLToPath } from "node:url"

import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
  type ListObjectVersionsCommandOutput,
  S3Client,
} from "@aws-sdk/client-s3"

import { chunks } from "../src/rows"

/** `noncurrent_days` in terraform/live/data/buckets.tf. */
export const KEPT_DAYS = 35
const DAY_MS = 86_400_000
const COPIES_AT_ONCE = 20
/** S3 takes this many names in one request to delete. */
const DELETE_AT_ONCE = 1_000

/** One version of a document, or the mark that it was deleted. */
interface Version {
  id: string
  ts: number
  isLatest: boolean
  /** Null for a deletion. */
  etag: string | null
}

export interface Plan {
  /** Documents that get an older version back. */
  back: { name: string; id: string; ts: number }[]
  /** Documents that did not exist at that moment. */
  gone: string[]
  /** How many are as they were. */
  same: number
}

async function versionsOf(
  client: S3Client,
  bucket: string,
  prefix: string
): Promise<Map<string, Version[]>> {
  const all = new Map<string, Version[]>()
  const add = (name = "", version: Version): void => {
    const known = all.get(name)
    if (known) known.push(version)
    else all.set(name, [version])
  }
  let next: { KeyMarker?: string; VersionIdMarker?: string } | null = {}
  while (next) {
    const page: ListObjectVersionsCommandOutput = await client.send(
      new ListObjectVersionsCommand({
        Bucket: bucket,
        Prefix: prefix,
        ...next,
      })
    )
    const { Versions = [], DeleteMarkers = [] } = page
    next = page.IsTruncated
      ? {
          KeyMarker: page.NextKeyMarker,
          VersionIdMarker: page.NextVersionIdMarker,
        }
      : null
    for (const { Key, VersionId, LastModified, IsLatest, ETag } of Versions)
      add(Key, {
        id: VersionId ?? "null",
        ts: LastModified?.getTime() ?? NaN,
        isLatest: IsLatest === true,
        etag: ETag ?? "",
      })
    for (const { Key, VersionId, LastModified, IsLatest } of DeleteMarkers)
      add(Key, {
        id: VersionId ?? "null",
        ts: LastModified?.getTime() ?? NaN,
        isLatest: IsLatest === true,
        etag: null,
      })
  }
  return all
}

/**
 * Newest first. S3 dates by the second and lists deletions apart, so two in one second are told
 * apart only when one of them is the latest. Else the document counts as the newer one: better one
 * too many than one missing. Two versions stay in S3's own order.
 */
const newestFirst = (a: Version, b: Version): number =>
  b.ts - a.ts ||
  Number(b.isLatest) - Number(a.isLatest) ||
  Number(a.etag === null) - Number(b.etag === null)

/** What has to be done so that everything under these prefixes is as it was at `at`. */
export async function planRestore(
  client: S3Client,
  bucket: string,
  prefixes: readonly string[],
  at: number,
  now: number
): Promise<Plan> {
  if (prefixes.length === 0 || prefixes.some((prefix) => prefix === ""))
    throw new Error("Name the documents, or the folders with a / at the end.")
  if (!Number.isFinite(at) || at > now)
    throw new Error("Give a moment in the past, such as 2027-01-15T12:00:00Z.")
  // What was overwritten before this may be gone, and then a document would look as if it had not existed.
  if (at < now - KEPT_DAYS * DAY_MS)
    throw new Error(`S3 keeps old versions for ${KEPT_DAYS} days only.`)
  const plan: Plan = { back: [], gone: [], same: 0 }
  const seen = new Set<string>()
  for (const prefix of prefixes)
    for (const [name, versions] of await versionsOf(client, bucket, prefix)) {
      if (seen.has(name)) continue
      seen.add(name)
      versions.sort(newestFirst)
      const latest = versions[0]?.etag ?? null
      const then = versions.find(({ ts }) => ts <= at)
      if ((then?.etag ?? null) === latest) plan.same += 1
      else if (then && then.etag !== null)
        plan.back.push({ name, id: then.id, ts: then.ts })
      else plan.gone.push(name)
    }
  return plan
}

export async function carryOut(
  client: S3Client,
  bucket: string,
  { back, gone }: Plan
): Promise<void> {
  for (const some of chunks(back, COPIES_AT_ONCE))
    await Promise.all(
      some.map(({ name, id }) =>
        client.send(
          new CopyObjectCommand({
            Bucket: bucket,
            Key: name,
            CopySource: `${bucket}/${encodeURIComponent(name)}?versionId=${encodeURIComponent(id)}`,
          })
        )
      )
    )
  for (const some of chunks(gone, DELETE_AT_ONCE)) {
    const { Errors = [] } = await client.send(
      new DeleteObjectsCommand({
        Bucket: bucket,
        Delete: { Quiet: true, Objects: some.map((Key) => ({ Key })) },
      })
    )
    // The answer is a 200 even when S3 kept every one of them.
    if (Errors[0])
      throw new Error(
        `S3 did not delete ${Errors.length} documents: ${Errors[0].Message ?? Errors[0].Code ?? "no reason given"}`
      )
  }
}

async function main(
  args: readonly string[],
  env: Record<string, string | undefined>
): Promise<void> {
  const isForReal = args.includes("--do")
  const [moment = "", ...prefixes] = args.filter((arg) => arg !== "--do")
  const { DOCUMENTS_BUCKET: bucket, AWS_REGION: region } = env
  if (!bucket || !region)
    throw new Error("Set DOCUMENTS_BUCKET and AWS_REGION, and try again.")
  // A time without a zone would be read in the zone of this computer.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/.test(moment))
    throw new Error("Write the moment first, in UTC: 2027-01-15T12:00:00Z.")
  const client = new S3Client({ region })
  const at = Date.parse(moment)
  const plan = await planRestore(client, bucket, prefixes, at, Date.now())
  const say = (words: string): void => void process.stdout.write(`${words}\n`)
  for (const { name, ts } of plan.back)
    say(`back    ${name}, as of ${new Date(ts).toISOString()}`)
  for (const name of plan.gone) say(`remove  ${name}`)
  if (isForReal) await carryOut(client, bucket, plan)
  say(
    `${isForReal ? "Done" : "Nothing was changed. With --do"}: ${plan.back.length} brought back, ${plan.gone.length} removed, ${plan.same} left as they are.`
  )
}

const started = process.argv[1]
if (started && realpathSync(started) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2), process.env).catch((error: unknown) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    )
    process.exitCode = 1
  })
