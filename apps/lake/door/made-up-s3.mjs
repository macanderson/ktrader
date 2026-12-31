// A stand-in for S3 for tests of the lake: put, get (whole or a range), head and list, for any key. It
// checks no signature. Files lie in `folder` under <bucket>/<key>. It answers on 127.0.0.1 only.
import { createHash } from "node:crypto"
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:http"
import { dirname, join, relative, resolve, sep } from "node:path"

// The tag comes from the bytes, as in S3: ClickHouse keeps what it knows of a file under its tag.
const facts = (bytes) => ({
  ETag: `"${createHash("md5").update(bytes).digest("hex")}"`,
  "Last-Modified": "Tue, 01 Jan 2030 00:00:00 GMT",
})

const filesBelow = (folder) =>
  !existsSync(folder)
    ? []
    : readdirSync(folder, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? filesBelow(join(folder, entry.name))
          : [join(folder, entry.name)]
      )

/** Starts it and gives back its address and how to stop it. */
export async function madeUpS3(folder) {
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://s3")
    const path = resolve(join(folder, decodeURIComponent(url.pathname)))
    if (path !== folder && !path.startsWith(folder + sep)) {
      response.writeHead(400).end()
      return
    }
    if (request.method === "PUT") {
      const parts = []
      request.on("data", (part) => parts.push(part))
      request.on("end", () => {
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, Buffer.concat(parts))
        response.writeHead(200, facts(Buffer.concat(parts))).end()
      })
      return
    }
    if (url.searchParams.has("list-type")) {
      const bucket = join(folder, url.pathname.split("/")[1])
      const prefix = url.searchParams.get("prefix") ?? ""
      const found = filesBelow(bucket)
        .map((file) => [
          relative(bucket, file),
          statSync(file).size,
          facts(readFileSync(file)).ETag,
        ])
        .filter(([key]) => key.startsWith(prefix))
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(
          ([key, size, tag]) =>
            `<Contents><Key>${key}</Key><LastModified>2030-01-01T00:00:00.000Z</LastModified><ETag>${tag}</ETag><Size>${size}</Size></Contents>`
        )
      response
        .writeHead(200, { "Content-Type": "application/xml" })
        .end(
          `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${found.join("")}</ListBucketResult>`
        )
      return
    }
    if (!existsSync(path) || statSync(path).isDirectory()) {
      response
        .writeHead(404, { "Content-Type": "application/xml" })
        .end("<Error><Code>NoSuchKey</Code></Error>")
      return
    }
    const whole = readFileSync(path)
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? "")
    const from = range ? Number(range[1]) : 0
    const to = range?.[2]
      ? Math.min(Number(range[2]), whole.length - 1)
      : whole.length - 1
    response.writeHead(range ? 206 : 200, {
      ...facts(whole),
      "Accept-Ranges": "bytes",
      "Content-Length": to - from + 1,
      ...(range && { "Content-Range": `bytes ${from}-${to}/${whole.length}` }),
    })
    response.end(
      request.method === "HEAD" ? undefined : whole.subarray(from, to + 1)
    )
  })
  await new Promise((done) => server.listen(0, "127.0.0.1", done))
  return {
    address: `http://127.0.0.1:${server.address().port}`,
    stop: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
