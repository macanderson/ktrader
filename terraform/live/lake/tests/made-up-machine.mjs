// What boot.sh puts beside the lake's server: S3 on port 9100, out of the folder /s3, and the page of the
// reference recorder on port 8789. Like Amazon's, this S3 gives nothing to a request without a signature: so
// ClickHouse has to ask with the machine's own keys, also for the tables that it knows from before a restart.
import { createServer, request } from "node:http"
import process from "node:process"

const { madeUpS3 } = await import(process.argv[2])
const { address } = await madeUpS3("/s3")
createServer((asked, answer) => {
  if (!asked.headers.authorization) {
    answer
      .writeHead(403, { "Content-Type": "application/xml" })
      .end(
        "<Error><Code>AccessDenied</Code><Message>unsigned</Message></Error>"
      )
    return
  }
  const passedOn = request(
    address + asked.url,
    { method: asked.method, headers: asked.headers },
    (got) => {
      answer.writeHead(got.statusCode, got.headers)
      got.pipe(answer)
    }
  )
  passedOn.on("error", () => answer.destroy())
  asked.pipe(passedOn)
}).listen(9100, "127.0.0.1")
createServer((_, answer) => answer.end("{}")).listen(8789, "127.0.0.1")
