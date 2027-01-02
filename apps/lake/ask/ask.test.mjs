// Proves `lake ask`: neither `author` nor `judge` gets a sealed row through any table, view or the
// s3() function, the role decides the login, and the eleven questions of ../README.md run on made-up rows.
//
// Run: node --test apps/lake/ask/ask.test.mjs, with the ClickHouse of ../sql/clickhouse-version.txt
// on the path or named in CLICKHOUSE. It starts a server of its own, about 40 seconds. No AWS:
// made-up-aws.mjs stands in for `aws`, and runs what the session's document runs.
// Parts: 1 the list of sealed series, 2 a made-up lake, 3 asking, 4 the tests.
import assert from "node:assert/strict"
import { execFile, execFileSync, spawn } from "node:child_process"
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, before, test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { madeUpS3 } from "../door/made-up-s3.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const lake = join(here, "..")
const clickhouse = process.env.CLICKHOUSE ?? "clickhouse"
const run = promisify(execFile)
// The door is the program that DOOR names, otherwise ../door/door.sh: to see this test fail, name one
// that opens `lake_sealed` after the real one ran.
const door = process.env.DOOR ?? join(lake, "door", "door.sh")

// 1 The list of sealed series -------------------------------------------------------------------------
// Which series are kept shut stands nowhere in this repository: the list is a file of
// macanderson/ktrader-data that every program gets at run time (README.md, "Sealed rows"). This test
// runs on a made-up list and made-up cases. LAKE_SEALED and LAKE_SEALED_CASES name others, so the real
// list can pass the same proof with cases of its own: only where the output stays private, because a
// failure prints tickers. README.md says the rule in words. These few lines are the rule as a program.

const MADE_UP_LIST = join(here, "made-up-sealed.tsv")
const MADE_UP_CASES = join(here, "made-up-sealed-cases.tsv")
const table = (path) =>
  readFileSync(path, "utf8")
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => line.split("\t"))

const LIST = process.env.LAKE_SEALED ?? MADE_UP_LIST
const [listHead, ...listLines] = table(LIST)
const SEALED = listLines.map(([series, from]) => ({
  stem: series.replace(/\*$/, ""),
  begins: series.endsWith("*"),
  from: Date.parse(from),
}))
const [casesHead, ...caseLines] = table(
  process.env.LAKE_SEALED_CASES ?? MADE_UP_CASES
)
const CASES = caseLines.map(([ticker, moment, sealed]) => ({
  ticker,
  moment: Date.parse(moment),
  sealed: sealed === "yes",
}))

/** Whether a row of this market that tells of this moment (ms) is sealed. */
const isSealed = (ticker, moment) => {
  const series = ticker.split("-")[0]
  return SEALED.some(
    ({ stem, begins, from }) =>
      (begins ? series.startsWith(stem) : series === stem) && moment >= from
  )
}
/** The same in SQL, for a table with `ticker`, `ts_ms` and `recv_ns`. */
const SEALED_SQL = `arrayExists((stem, begins, from) ->
    if(begins, startsWith(splitByChar('-', ticker)[1], stem), splitByChar('-', ticker)[1] = stem)
      AND if(ts_ms > 0, ts_ms, toInt64(intDiv(recv_ns, 1000000))) >= from,
    [${SEALED.map(({ stem }) => `'${stem}'`)}], [${SEALED.map(({ begins }) => Number(begins))}],
    [${SEALED.map(({ from }) => `toInt64(${from})`)}])`

// 2 A made-up lake --------------------------------------------------------------------------------------
// The made-up frames of ../testdata go through the SQL of ../sql, as the loader has it. Each table gets
// three kinds of rows: the frames as they are (1 January 2030, so held), the same four years earlier
// (old enough for `author`), and for every case of the list the same rows under that ticker at that
// moment. The list then sorts them into `lake` and `lake_sealed`.

const TABLES = [
  "book_changes",
  "book_full",
  "trades",
  "quotes",
  "life",
  "index_1s",
  "index_5hz",
  "perp_changes",
  "perp_full",
  "perp_trades",
  "perp_quotes",
  "notes",
  "bot_log",
]
// These name a market. The others hold no row of one.
const WITH_TICKER = TABLES.filter(
  (name) => !["index_1s", "index_5hz", "notes"].includes(name)
)
const FOUR_YEARS_MS = 1461 * 86_400_000
// Rows from before this moment lie in the bucket, later ones on the fast disk.
const FAST_FROM_NS = `${Date.UTC(2029, 0, 1)}000000`
const PASSWORDS = {
  boss: "made-up-boss",
  author: "made-up-author",
  judge: "made-up-judge",
  loader: "made-up-loader",
}
const PURPOSE = "all-data S4: the test of lake ask"
let folder, server, s3, url, port, bin, machineList

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => done(port))
    })
  })

async function boss(sql) {
  const response = await fetch(
    `${url}/?log_comment=${encodeURIComponent(PURPOSE)}`,
    {
      method: "POST",
      body: sql,
      headers: {
        "X-ClickHouse-User": "boss",
        "X-ClickHouse-Key": PASSWORDS.boss,
      },
    }
  )
  const text = (await response.text()).trim()
  assert.ok(response.ok && !/DB::Exception/.test(text), `${sql}\n${text}`)
  return text
}

/** The frames as rows, one file a table, made by the SQL of ../sql in `clickhouse local`. */
function convert() {
  const testdata = join(lake, "testdata")
  const bots = join(lake, "sql", "bots_testdata")
  const sql = (name) => readFileSync(join(lake, "sql", `${name}.sql`), "utf8")
  writeFileSync(
    join(folder, "convert.sql"),
    [
      `CREATE VIEW raw_lines AS SELECT substring(_path, ${testdata.length + 2}) AS src_key,
         toUInt32(_row_number + 1) AS src_line, extract(_path, 'node=([^/]+)') AS node, line
       FROM file('${testdata}/tape/v1/**/*.tsv', 'LineAsString');`,
      sql("frames"),
      // The records of our own bots come from files of their own.
      sql("bot_frames").replace(
        "FROM raw_lines",
        `FROM (SELECT substring(_path, ${bots.length + 2}) AS src_key, toUInt32(assumeNotNull(_row_number) + 1) AS src_line,
           'bot' AS node, line FROM file('${bots}/lake/v1/**/*.tsv', 'LineAsString'))`
      ) + ";",
      ...TABLES.map(
        (name) =>
          `SELECT * FROM (${sql(name)}\n) INTO OUTFILE '${folder}/files/${name}.native' FORMAT Native;`
      ),
    ].join("\n")
  )
  execFileSync(
    clickhouse,
    [
      "local",
      "--path",
      join(folder, "local"),
      "--queries-file",
      join(folder, "convert.sql"),
    ],
    { stdio: ["ignore", "pipe", "pipe"] }
  )
}

const parquet = (kind, name, object = "date=2026-01-01/hour=00/a.parquet") =>
  `'${s3.address}/lake/${kind}/${name}/${object}', 'k', 's', 'Parquet'`

async function makeTable(name) {
  const frames = `file('${name}.native', 'Native')`
  const cases = WITH_TICKER.includes(name)
    ? `UNION ALL SELECT frames.* REPLACE (cases.ticker AS ticker,
           toUInt64(cases.moment) * 1000000 + src_line AS recv_ns, if(ts_ms > 0, cases.moment, ts_ms) AS ts_ms
           ${name === "life" ? ", splitByChar('-', cases.ticker)[1] AS series" : ""})
         FROM ${frames} AS frames CROSS JOIN stage.cases AS cases`
    : ""
  await boss(
    `CREATE TABLE stage.${name} ENGINE = Memory AS
     SELECT * FROM ${frames}
     UNION ALL SELECT * REPLACE (toUInt64(recv_ns - toUInt64(${FOUR_YEARS_MS}) * 1000000) AS recv_ns,
       if(ts_ms > 0, ts_ms - ${FOUR_YEARS_MS}, ts_ms) AS ts_ms) FROM ${frames}
     ${cases}`
  )
  // Both nodes hear every trade.
  if (name === "trades")
    await boss(
      `INSERT INTO stage.trades SELECT * REPLACE ('a' AS node, recv_ns + 1 AS recv_ns,
         replaceOne(src_key, 'node=b', 'node=a') AS src_key) FROM stage.trades WHERE node = 'b'`
    )
  const sealed = WITH_TICKER.includes(name) ? SEALED_SQL : "0"
  for (const [database, kind, where] of [
    ["lake", "v1", `NOT ${sealed}`],
    ["lake_sealed", "v1-sealed", sealed],
  ]) {
    if (where === "0") continue
    const to = `${database}.${name}`
    await boss(
      `CREATE TABLE ${to}_fast ENGINE = MergeTree ORDER BY recv_ns AS
       SELECT * FROM stage.${name} WHERE ${where} AND recv_ns >= ${FAST_FROM_NS}`
    )
    await boss(
      `INSERT INTO FUNCTION s3(${parquet(kind, name)})
       SELECT * FROM stage.${name} WHERE ${where} AND recv_ns < ${FAST_FROM_NS}`
    )
    await boss(
      `CREATE TABLE ${to}_older AS ${to}_fast ENGINE = S3(${parquet(kind, name, "**.parquet")})`
    )
    // The bucket has the days of the fast disk too.
    const both = `SELECT * FROM ${to}_fast UNION ALL SELECT * FROM ${to}_older WHERE extract(_path, 'date=([0-9-]+)') < '2029-01-01'`
    if (name !== "trades") {
      await boss(`CREATE VIEW ${to} SQL SECURITY INVOKER AS ${both}`)
      continue
    }
    // As ../tables.go makes them: every node's row, and one row a trade.
    await boss(`CREATE VIEW ${to}_heard SQL SECURITY INVOKER AS ${both}`)
    await boss(
      `CREATE VIEW ${to} SQL SECURITY INVOKER AS SELECT * FROM (${both}) ORDER BY ticker, recv_ns, node
       LIMIT 1 BY ticker, trade_id, ts_ms, if(trade_id = '', (src_key, src_line), ('', toUInt32(0)))`
    )
  }
}

before(async () => {
  folder = mkdtempSync(join(tmpdir(), "lake-ask-"))
  for (const name of [
    "s3",
    "files",
    "bin",
    "etc",
    "logins/author",
    "logins/judge",
  ])
    mkdirSync(join(folder, name), { recursive: true })
  convert()
  s3 = await madeUpS3(join(folder, "s3"))
  const [http, tcp] = [await freePort(), await freePort()]
  url = `http://127.0.0.1:${http}`
  port = String(tcp)
  // As in ../door/door.test.mjs: what the package's own config.xml has and matters here.
  writeFileSync(
    join(folder, "config.xml"),
    `<clickhouse>
      <logger><level>warning</level><log>${folder}/log</log></logger>
      <listen_host>127.0.0.1</listen_host><http_port>${http}</http_port><tcp_port>${tcp}</tcp_port>
      <path>${folder}/data/</path><tmp_path>${folder}/tmp/</tmp_path><user_files_path>${folder}/files/</user_files_path>
      <user_directories><users_xml><path>${folder}/users.xml</path></users_xml><local_directory><path>${folder}/access/</path></local_directory></user_directories>
      <access_control_improvements>
        <users_without_row_policies_can_read_rows>true</users_without_row_policies_can_read_rows>
        <select_from_system_db_requires_grant>true</select_from_system_db_requires_grant>
        <select_from_information_schema_requires_grant>true</select_from_information_schema_requires_grant>
        <settings_constraints_replace_previous>true</settings_constraints_replace_previous>
      </access_control_improvements>
      <query_log><database>system</database><table>query_log</table></query_log>
      <s3><lake><endpoint>${s3.address}/lake/</endpoint><access_key_id>k</access_key_id><secret_access_key>s</secret_access_key></lake></s3>
    </clickhouse>`
  )
  writeFileSync(
    join(folder, "users.xml"),
    `<clickhouse><profiles><default/></profiles><quotas><default/></quotas><users><boss>
      <password>${PASSWORDS.boss}</password><networks><ip>127.0.0.1</ip></networks><profile>default</profile><quota>default</quota>
      <access_management>1</access_management><named_collection_control>1</named_collection_control>
    </boss></users></clickhouse>`
  )
  server = spawn(
    clickhouse,
    ["server", `--config-file=${join(folder, "config.xml")}`],
    { cwd: folder, stdio: "ignore" }
  )
  let failed
  server.on("error", (error) => (failed = error))
  server.on("exit", (code) => (failed ??= new Error(`it ended with ${code}`)))
  for (;;) {
    if (failed) throw new Error(`No ClickHouse server: ${failed.message}`)
    if (
      await fetch(`${url}/ping`).then(
        (r) => r.ok,
        () => false
      )
    )
      break
    await sleep(100)
  }

  for (const name of ["lake", "lake_sealed", "stage"])
    await boss(`CREATE DATABASE ${name}`)
  await boss(
    `CREATE TABLE stage.cases ENGINE = Memory AS SELECT * FROM values('ticker String, moment Int64',
       ${CASES.map(({ ticker, moment }) => `('${ticker}', ${moment})`)})`
  )
  await Promise.all(TABLES.map(makeTable))
  await boss(
    `CREATE TABLE lake.loaded_fast ENGINE = MergeTree ORDER BY src_key AS
     SELECT DISTINCT src_key, '1.0' AS version FROM (${TABLES.map((name) => `SELECT toString(src_key) AS src_key FROM stage.${name}`).join(" UNION ALL ")})
     WHERE startsWith(src_key, 'tape/')`
  )
  // The loader's scaffolding is no part of the lake: what stays is what a reader could reach.
  await boss("DROP DATABASE stage")
  for (const name of TABLES) rmSync(join(folder, "files", `${name}.native`))

  await run(door, {
    env: {
      PATH: process.env.PATH,
      CLICKHOUSE: clickhouse,
      CLICKHOUSE_PORT: port,
      CLICKHOUSE_USER: "boss",
      CLICKHOUSE_PASSWORD: PASSWORDS.boss,
      AUTHOR_PASSWORD: PASSWORDS.author,
      JUDGE_PASSWORD: PASSWORDS.judge,
      LOADER_PASSWORD: PASSWORDS.loader,
      HOLD_DAYS: "28",
    },
  })
  // What the loader does at its start when every file is sorted: until then nobody else reads a row (../hidden.go).
  await boss("TRUNCATE TABLE lake_load.unsorted")

  // The machine as terraform/live/lake/server/install.sh leaves it: a user for each login who reads
  // that login's password and no other. Here a folder stands for what a user can read. The machine
  // also has the list that its rows were sorted by. MADE_UP_SEALED names another file for one question.
  for (const login of ["author", "judge"])
    writeFileSync(join(folder, "logins", login, login), PASSWORDS[login])
  machineList = join(folder, "etc", "sealed.tsv")
  copyFileSync(LIST, machineList)
  bin = join(folder, "bin")
  const program = (name, text) =>
    writeFileSync(join(bin, name), `#!/bin/bash\n${text}\n`, { mode: 0o755 })
  program("aws", `exec "${process.execPath}" "${here}/made-up-aws.mjs" "$@"`)
  program("session-manager-plugin", "exit 0")
  // runuser -u lake-<login> -- <program> <arguments>
  program(
    "runuser",
    `[[ $1 == -u && $3 == -- ]] || exit 64
LAKE_LOGINS=${folder}/logins/\${2#lake-} LAKE_SEALED=\${MADE_UP_SEALED-${machineList}} exec "\${@:4}"`
  )
})

after(async () => {
  s3?.stop()
  if (server && server.exitCode === null) {
    const ended = new Promise((done) => server.once("exit", done))
    server.kill("SIGKILL")
    await ended
  }
  if (folder) rmSync(folder, { recursive: true, force: true })
})

// 3 Asking ----------------------------------------------------------------------------------------------

/**
 * `lake ask` as a role on AWS that may start the documents of `may` ("author", "judge", "author judge"
 * or ""). Its input is closed, as in a cloud session. Gives the exit code and both outputs.
 */
async function ask(may, args, { env = {}, purpose = PURPOSE, input } = {}) {
  const child = spawn(
    join(here, "lake"),
    ["ask", ...args, ...(purpose === null ? [] : ["--purpose", purpose])],
    {
      env: {
        PATH: `${bin}:${process.env.PATH}`,
        HOME: folder,
        CLICKHOUSE_URL: url,
        MADE_UP_MAY: may,
        ...env,
      },
      stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    }
  )
  if (input !== undefined) child.stdin.end(input)
  const out = []
  const err = []
  child.stdout.on("data", (chunk) => out.push(chunk))
  child.stderr.on("data", (chunk) => err.push(chunk))
  const code = await new Promise((done) => child.once("close", done))
  return {
    code,
    out: Buffer.concat(out),
    text: Buffer.concat(out).toString(),
    err: Buffer.concat(err).toString(),
  }
}

/** The rows of an answer without names: lists of texts. Fails when the question was refused. */
async function rows(may, sql, ...args) {
  const got = await ask(may, [sql, "--format", "TSV", ...args])
  assert.equal(got.code, 0, `${may}: ${sql}\n${got.err}`)
  return got.text === ""
    ? []
    : got.text
        .replace(/\n$/, "")
        .split("\n")
        .map((line) => line.split("\t"))
}

/**
 * The program on the server with a request as it stands, past `lake`: what a role sends that starts its
 * document by hand. `logins` is the folder of the passwords that the program's user can read, and
 * `sealed` the machine's list of sealed series: null for a machine that was told of none.
 */
const answer = (logins, request, { input = "", sealed = machineList } = {}) => {
  const ran = run(join(here, "answer.sh"), [request], {
    env: {
      PATH: process.env.PATH,
      CLICKHOUSE_URL: url,
      LAKE_LOGINS: logins,
      ...(sealed === null ? {} : { LAKE_SEALED: sealed }),
    },
  })
  ran.child.stdin.end(input)
  return ran.then(
    ({ stdout }) => ({ code: 0, stdout }),
    ({ code, stdout }) => ({ code, stdout })
  )
}
const packed = (text) => Buffer.from(text).toString("base64")
/** A request in the form that `lake` sends. `values` are `<name>=<value>` for `{<name>:<type>}`. */
const requestOf = (
  sql,
  { purpose = PURPOSE, format = "TSV", values = [] } = {}
) =>
  ["1", sql, purpose, format, "lake", ...values]
    .map((part, at) => (at === 0 ? part : packed(part)))
    .join(".")
/** What lies between the two marks of an answer. */
const unpacked = (stdout) =>
  execFileSync("gzip", ["--decompress"], {
    input: Buffer.from(stdout.split("\n").slice(2, -2).join(""), "base64"),
  }).toString()

/** Every table and view of the server that names a market, whatever it is called. */
async function relations() {
  const text = await boss(
    `SELECT DISTINCT concat(database, '.', table) FROM system.columns
     WHERE name = 'ticker' AND database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')
     ORDER BY 1 FORMAT TSV`
  )
  return text.split("\n")
}

// 4 The tests -------------------------------------------------------------------------------------------

test("the list of sealed series stands nowhere in this package: every series that it names is made up", () => {
  // Which series a plan keeps shut is a fact of macanderson/ktrader-data, and this repository is public.
  // The frames of ../testdata trade KXMADEUP, and whatever is named here begins so too.
  const files = [
    ...readdirSync(here).map((name) => join(here, name)),
    join(lake, "README.md"),
  ]
  for (const file of files)
    for (const [series] of readFileSync(file, "utf8").matchAll(
      /\bKX[A-Z0-9]+/g
    ))
      assert.ok(
        series.startsWith("KXMADEUP"),
        `${file} names ${series}. Name made-up series only: KXMADEUP15M.`
      )
  for (const [series] of table(MADE_UP_LIST).slice(1))
    assert.match(series, /^KXMADEUP[A-Z0-9]+\*?$/, MADE_UP_LIST)
  for (const [ticker] of table(MADE_UP_CASES).slice(1))
    assert.match(ticker, /^KXMADEUP/, MADE_UP_CASES)
})

test("every line of the list names a series, a moment, what opens it and who says so, and has cases", () => {
  assert.deepEqual(listHead, ["series", "from", "opens_when", "source"])
  assert.deepEqual(casesHead, ["ticker", "moment", "sealed"])
  assert.ok(listLines.length > 0, "a list names a series")
  listLines.forEach(([series, from, opens, source, ...more], at) => {
    // By its number: a line of the real list stands in no log.
    const line = `line ${at + 1} of the list`
    assert.ok(/^KX[A-Z0-9]*[A-Z0-9]\*?$/.test(series), `${line}: a series`)
    assert.ok(
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(from),
      `${line}: a moment`
    )
    assert.ok(opens && source && more.length === 0, `${line}: four columns`)
    const stem = series.replace(/\*$/, "")
    const mine = CASES.filter(({ ticker }) => ticker.startsWith(stem))
    assert.ok(
      mine.some(({ sealed }) => sealed),
      `${line}: a sealed case`
    )
    assert.ok(
      mine.some(({ sealed }) => !sealed),
      `${line}: a case from before it`
    )
  })
  for (const { ticker, moment, sealed } of CASES)
    assert.equal(
      isSealed(ticker, moment),
      sealed,
      `${ticker} at ${new Date(moment).toISOString()}`
    )
})

test("the program on the server answers nobody without the list of sealed series", async () => {
  const logins = join(folder, "logins", "author")
  const request = requestOf("SELECT 1")
  const head = "series\tfrom\topens_when\tsource"
  const good =
    "KXMADEUP15M\t2028-03-01T00:00:00Z\ta made-up test has run\ta made-up plan"
  let lists = 0
  const list = (text) => {
    const path = join(folder, "etc", `a-list-${++lists}.tsv`)
    writeFileSync(path, text)
    return path
  }
  // It is a list: comments, empty lines, the line ends of another machine, no line end at the end.
  for (const text of [
    `${head}\n${good}\n`,
    `# a comment\n\n${head}\r\n${good}\r\n# another\n${good.replace("15M", "B*")}`,
  ]) {
    const got = await answer(logins, request, { sealed: list(text) })
    assert.deepEqual([got.code, unpacked(got.stdout)], [0, "1\n"], text)
  }
  // No list is never "nothing is sealed": whatever is wrong with it, nothing is asked.
  const wrong = [
    [null, /LAKE_SEALED|sealed\.tsv/],
    [join(folder, "etc", "no-such-file.tsv"), /no such file/],
    [join(folder, "etc"), /no such file/],
    [list(""), /names no series/],
    [list(`# only a comment\n${head}\n`), /names no series/],
    [list(`${good}\n`), /line 1 has to name the columns/],
    [
      list(`${head}\n${good}\nKXMADEUPWRONG\t2028-03-01T00:00:00Z\ta test\n`),
      /line 3 /,
    ],
    [
      list(`${head}\nkxmadeupwrong\t2028-03-01T00:00:00Z\ta test\ta plan\n`),
      /line 2 /,
    ],
    [
      list(`${head}\nKXMADEUPWRONG\tthe first of March\ta test\ta plan\n`),
      /line 2 /,
    ],
    [
      list(`${head}\nKXMADEUPWRONG\t2028-03-01 00:00:00\ta test\ta plan\n`),
      /line 2 /,
    ],
    [list(`${head}\n*\t2028-03-01T00:00:00Z\ta test\ta plan\n`), /line 2 /],
    [
      list(`${head}\n\tKXMADEUPWRONG\t2028-03-01T00:00:00Z\ta test\ta plan\n`),
      /line 2 /,
    ],
  ]
  for (const [sealed, says] of wrong) {
    const got = await answer(logins, request, { sealed })
    const said = unpacked(got.stdout)
    assert.equal(got.code, 2, `${sealed}: ${said}`)
    assert.match(said, says)
    assert.match(said, /kept shut/)
    // A wrong line is named by its number. Its text may be a line of the real list, and an answer is read.
    assert.doesNotMatch(said, /KXMADEUPWRONG|kxmadeupwrong|a test|a plan/i)
  }
  // The asker hears of it, and gets no row.
  const asked = await ask("author", ["SELECT 1"], {
    env: { MADE_UP_SEALED: join(folder, "etc", "no-such-file.tsv") },
  })
  assert.deepEqual([asked.code, asked.text], [1, ""])
  assert.match(asked.err, /kept shut/)
  // Not for want of a question that works: the same one with the machine's list.
  assert.deepEqual(await rows("author", "SELECT 1"), [["1"]])
})

test("the made-up lake holds sealed rows where the list sends them, and whoever may reads them", async () => {
  const sealed = CASES.filter(({ sealed }) => sealed).length
  for (const name of WITH_TICKER) {
    const [all, markets, wrong] = (
      await boss(
        `SELECT count(), uniqExact(ticker), countIf(NOT ${SEALED_SQL}) FROM lake_sealed.${name} FORMAT TSV`
      )
    ).split("\t")
    assert.ok(Number(all) >= sealed, `lake_sealed.${name}: ${all} rows`)
    assert.equal(Number(markets), sealed, `lake_sealed.${name}`)
    assert.equal(wrong, "0", `lake_sealed.${name}`)
    for (const part of ["_fast", "_older"])
      assert.notEqual(
        await boss(`SELECT count() FROM lake_sealed.${name}${part}`),
        "0",
        `lake_sealed.${name}${part}`
      )
    // The cases from before a line's moment are open rows.
    assert.equal(
      await boss(
        `SELECT uniqExact(ticker) FROM lake.${name} WHERE ticker IN (${CASES.filter(({ sealed }) => !sealed).map(({ ticker }) => `'${ticker}'`)})`
      ),
      String(CASES.length - sealed),
      `lake.${name}`
    )
  }
})

test("neither author nor judge gets a sealed row through any table or view", async () => {
  const all = await relations()
  // Two parts and a view on each side, and the second view of `trades`.
  assert.equal(all.length, WITH_TICKER.length * 6 + 2, all.join(" "))
  for (const may of ["author", "judge"])
    await Promise.all(
      all.map(async (relation) => {
        const got = await ask(may, [
          `SELECT count(), countIf(${SEALED_SQL}) FROM ${relation}`,
          "--format",
          "TSV",
        ])
        if (relation.startsWith("lake_sealed.")) {
          assert.equal(got.code, 1, `${may}: ${relation} ${got.text}`)
          assert.match(got.err, /ACCESS_DENIED/, relation)
          assert.equal(got.text, "", relation)
        } else {
          assert.equal(got.code, 0, `${may}: ${relation} ${got.err}`)
          const [count, sealed] = got.text.trim().split("\t")
          assert.equal(sealed, "0", `${may}: ${relation}`)
          // Not for want of rows: `judge` reads every part, `author` the old days at least.
          if (may === "judge" || !relation.endsWith("_fast"))
            assert.ok(Number(count) > 0, `${may}: ${relation} is empty`)
        }
      })
    )
})

test("neither author nor judge gets a sealed row through s3(), another function or another database", async () => {
  const file = parquet("v1-sealed", "trades")
  const ways = [
    `s3(${file})`,
    `s3(${file.replace("2026-01-01", "*")})`,
    `s3(${parquet("v1-sealed", "*")})`,
    `url('${s3.address}/lake/v1-sealed/trades/date=2026-01-01/hour=00/a.parquet', 'Parquet')`,
    `remote('127.0.0.1:${port}', 'lake_sealed', 'trades', 'boss', '${PASSWORDS.boss}')`,
    `remote('127.0.0.1:${port}', 'lake_sealed', 'trades', 'loader', '${PASSWORDS.loader}')`,
    "merge('lake_sealed', '^trades')",
    "view(SELECT * FROM lake_sealed.trades)",
    "mergeTreeIndex('lake_sealed', 'trades_fast')",
    "lake_sealed.`trades`",
  ]
  // The same ways do give rows to whoever has the right: otherwise a refusal would prove nothing.
  for (const way of [ways[0], ways[2], ways[4], ways[5], ways[7]])
    assert.notEqual(await boss(`SELECT count() FROM ${way}`), "0", way)
  for (const may of ["author", "judge"]) {
    await Promise.all(
      ways.map(async (way) => {
        const got = await ask(may, [`SELECT * FROM ${way}`])
        assert.equal(got.code, 1, `${may}: ${way} gave ${got.text}`)
        assert.equal(got.text, "", way)
        assert.match(
          got.err,
          /ACCESS_DENIED|UNKNOWN_TABLE|READONLY|CANNOT_EXTRACT_TABLE_STRUCTURE/,
          way
        )
      })
    )
    // The sealed database as the one that is asked when the question names none.
    const inside = await ask(may, [
      "SELECT count() FROM trades",
      "--database",
      "lake_sealed",
    ])
    assert.equal(inside.code, 1, inside.text)
    assert.equal(inside.text, "")
    // What the server lists of it: nothing, so no ticker and no count either.
    for (const list of ["tables", "columns", "parts"]) {
      const got = await ask(may, [
        `SELECT * FROM system.${list} WHERE database = 'lake_sealed'`,
        "--format",
        "TSV",
      ])
      assert.ok(got.code === 1 || got.text === "", `${may}: system.${list}`)
    }
  }
})

test("the role on AWS decides the login, and no word of the command does", async () => {
  const who = "SELECT currentUser()"
  assert.deepEqual(await rows("author", who), [["author"]])
  assert.deepEqual(await rows("judge", who), [["judge"]])
  // Whoever may be both is `author`, like everybody who says nothing more.
  assert.deepEqual(await rows("author judge", who), [["author"]])
  // Also when the session as `author` fails: `judge` is asked only when AWS refuses the first document.
  const calls = join(folder, "calls-of-both")
  const broken = await ask("author judge", [who], {
    env: { MADE_UP_BROKEN: "author", MADE_UP_CALLS: calls },
  })
  assert.deepEqual([broken.code, broken.text], [2, ""])
  assert.match(broken.err, /TargetNotConnected/)
  assert.deepEqual(readFileSync(calls, "utf8").trim().split("\n"), [
    "ec2 describe-instances",
    "ssm start-session ktrader-lake-ask-author",
  ])
  const none = await ask("", [who])
  assert.equal(none.code, 2)
  assert.equal(none.text, "")
  assert.match(none.err, /AccessDenied[^]*neither as author nor as judge/)
  for (const word of [
    ["--login", "judge"],
    ["--user=loader"],
    ["--as", "judge"],
  ]) {
    const got = await ask("author", [who, ...word])
    assert.equal(got.code, 64, word.join(" "))
    assert.equal(got.text, "")
  }
  // A name and a password in the question's own settings are the server's to refuse.
  const settings = await ask("author", [
    `${who} SETTINGS user = 'judge', readonly = 0`,
  ])
  assert.equal(settings.code, 1, settings.text)
  // The days of the hold are what tells the two apart: the frames of 2030 are held.
  const held = `SELECT count() FROM lake.quotes WHERE recv_ns >= ${FAST_FROM_NS}`
  assert.deepEqual(await rows("author", held), [["0"]])
  assert.notDeepEqual(await rows("judge", held), [["0"]])
})

test("the program on the server never asks as loader, and refuses a user without a login", async () => {
  const request = requestOf("SELECT currentUser()")

  const onlyLoader = join(folder, "logins", "loader")
  mkdirSync(onlyLoader)
  writeFileSync(join(onlyLoader, "loader"), PASSWORDS.loader)
  for (const logins of [onlyLoader, join(folder, "bin")]) {
    const got = await answer(logins, request)
    assert.equal(got.code, 2, logins)
    assert.match(unpacked(got.stdout), /has no login of the lake/)
  }
  // Root reads every password, and is `author` all the same.
  const every = join(folder, "logins", "every")
  mkdirSync(every)
  for (const [login, password] of Object.entries(PASSWORDS))
    writeFileSync(join(every, login), password)
  const root = await answer(every, request)
  assert.equal(root.code, 0)
  assert.equal(unpacked(root.stdout), "author\n")

  // A request of another form runs nothing: not as a question, and not as a command of the shell.
  const mark = join(folder, "ran")
  for (const bad of [
    "",
    "SELECT 1",
    `1.a.b.c.d;touch ${mark}`,
    `1.$(touch ${mark}).b.c.d`,
    `2.${request.slice(2)}`,
    `1.${packed("SELECT 1")}.${packed(PURPOSE)}.${packed("TSV; touch " + mark)}.${packed("lake")}`,
    `1.${packed("SELECT 1")}.${packed(PURPOSE)}.${packed("TSV")}.${packed("lake --user=loader")}`,
    `${request}.${packed("--user=loader")}`,
  ]) {
    const got = await answer(every, bad)
    assert.equal(got.code, 2, bad)
  }
  assert.ok(!existsSync(mark))
  // And the session's document lets nothing else through: the same form, said a second time.
  const document = JSON.parse(
    readFileSync(join(here, "session.json.tpl"), "utf8").replaceAll(
      "${login}",
      "author"
    )
  )
  assert.equal(document.sessionType, "NonInteractiveCommands")
  assert.ok(
    readFileSync(join(here, "answer.sh"), "utf8").includes(
      `[[ $request =~ ${document.parameters.request.allowedPattern} ]]`
    ),
    "answer.sh and session.json.tpl allow the same form of request"
  )
  assert.match(
    document.properties.linux.commands,
    /^runuser -u lake-author -- \S+\/answer\.sh \{\{ request \}\}$/
  )
  const direct = await run(
    join(bin, "aws"),
    [
      "ssm",
      "start-session",
      "--document-name",
      "ktrader-lake-ask-author",
      "--parameters",
      JSON.stringify({ request: [`1.a.b.c.d;touch ${mark}`] }),
    ],
    { env: { PATH: process.env.PATH, MADE_UP_MAY: "author" } }
  ).catch((error) => error)
  assert.match(direct.stderr, /does not match the allowed pattern/)
  assert.ok(!existsSync(mark))
})

test("a question arrives as it was written, with its parameters, and writes and reads no file on the server", async () => {
  // Nothing in a question or in a value means anything to a shell on the way.
  const odd = "it's $(id) `id` ; \" | > /tmp/x é"
  const arrived = await ask("author", [
    `SELECT {odd:String} AS s, '$(id) \`id\` ; " | > /tmp/x' AS t`,
    `--param_odd=${odd}`,
    "--format",
    "JSONEachRow",
  ])
  assert.deepEqual(JSON.parse(arrived.text), {
    s: odd,
    t: '$(id) `id` ; " | > /tmp/x',
  })
  assert.deepEqual(
    await rows(
      "author",
      "SELECT {a:UInt8} + {b:UInt8}, 'a;b', $$c'd$$",
      "--param_a=1",
      "--param_b=2"
    ),
    [["3", "a;b", "c\\'d"]]
  )
  // The question on the input, and the database that it does not name.
  const piped = await ask("author", ["-", "--format=TSV"], {
    input: "SELECT count() > 0 FROM trades",
  })
  assert.deepEqual([piped.code, piped.text], [0, "1\n"])
  // The answer comes back to whoever asked, and no file is made: not even an empty one.
  const file = join(folder, "written.tsv")
  const kept = join(folder, "kept.tsv")
  writeFileSync(kept, "as it was\n")
  for (const may of ["author", "judge"])
    for (const clause of [
      `INTO OUTFILE '${file}'`,
      `INTO OUTFILE '${file}' TRUNCATE`,
      `INTO OUTFILE '${kept}' APPEND`,
      `INTO OUTFILE '${kept}' TRUNCATE`,
      `INTO OUTFILE '${file}' AND STDOUT`,
    ]) {
      const written = await ask(may, [`SELECT 1 ${clause}`, "--format", "TSV"])
      assert.deepEqual([written.code, written.text], [0, "1\n"], clause)
      assert.ok(!existsSync(file), `${clause} made a file on the server`)
      assert.equal(readFileSync(kept, "utf8"), "as it was\n", clause)
    }
  // Nor does it read one. Some formats take their form from a file of the machine: the server refuses the
  // setting that names it, because the login is read-only. And a question is one statement.
  const form = join(folder, "form.txt")
  writeFileSync(form, "the file was read ${data}\n")
  for (const [sql, format] of [
    [`SELECT 1 SETTINGS format_template_resultset = '${form}'`, "Template"],
    [`SET format_template_resultset = '${form}'; SELECT 1`, "Template"],
    [`SELECT 1 SETTINGS format_template_row = '${form}'`, "Template"],
    [`SELECT 1 SETTINGS format_schema = '${form}:x'`, "Protobuf"],
  ]) {
    const read = await ask("author", [sql, "--format", format])
    assert.deepEqual([read.code, read.text], [1, ""], sql)
    assert.match(
      read.err,
      sql.startsWith("SET") ? /Multi-statements are not allowed/ : /READONLY/,
      sql
    )
    assert.doesNotMatch(read.err, /the file was read/, sql)
  }
})

test("a value arrives as it was written, whatever signs it holds", async () => {
  for (const value of [
    "",
    " ",
    "a\\tb",
    "C:\\new",
    "\\",
    "\\\\",
    "ends with a backslash\\",
    "\\N",
    "a\tb",
    "a\nb",
    "a\r\n",
    "x\n",
    "x\n\n",
    "\n",
    "'\"`$(id)%41&param_v=x;type=text/plain",
    "@/etc/hostname",
    "</etc/hostname",
    "é ✓",
    "x".repeat(30_000),
  ]) {
    const got = await ask("author", [
      "SELECT {v:String} AS v",
      `--param_v=${value}`,
      "--format",
      "JSONEachRow",
    ])
    assert.equal(got.code, 0, `${JSON.stringify(value)}: ${got.err}`)
    assert.deepEqual(JSON.parse(got.text), { v: value })
  }
  // A list, a tuple and a map are written as SQL writes them, and another type stays as it was.
  for (const [type, value, arrived] of [
    ["Array(String)", "['a\\\\b', 'c\td\ne', '']", ["a\\b", "c\td\ne", ""]],
    [" Tuple(String, UInt8)", "('a\\\\b', 7)", ["a\\b", 7]],
    ["Map(String, String)", "{'k': 'a\\\\b'}", { k: "a\\b" }],
    ["Nullable(String)", "a\\b", "a\\b"],
    ["LowCardinality(String)", "['a\\b']", "['a\\b']"],
  ]) {
    const got = await ask("author", [
      `SELECT {v:${type}} AS v`,
      `--param_v=${value}`,
      "--format=JSONEachRow",
    ])
    assert.equal(got.code, 0, `${type}: ${got.err}`)
    assert.deepEqual(JSON.parse(got.text), { v: arrived }, type)
  }
})

test("a question that begins with a command of ClickHouse's client is refused by the server", async () => {
  // The client is a program for a person at the machine and has commands of its own: its page "ClickHouse
  // Client" lists them. Here none of them is one: the server alone reads the question, and knows only SQL.
  const mark = join(folder, "command-ran")
  const file = join(folder, "on-the-machine.sql")
  writeFileSync(file, "SELECT 'the file was read'")
  const commands = [
    ...[
      "\\i",
      " \\i",
      ";\\i",
      "\n ; ;\t\\i",
      "\\I",
      "\\ir",
      "\\include",
    ].flatMap((command) =>
      [
        file,
        `'${file}'`,
        join(folder, "logins", "author", "author"),
        join(folder, "logins", "judge", "judge"),
      ].map((path) => `${command} ${path}`)
    ),
    `SELECT 1; \\i ${file}`,
    `\\! touch ${mark}`,
    `!touch ${mark}`,
    `\\o ${mark}`,
    `\\copy ${mark}`,
    `\\e ${mark}`,
    "\\l",
    "\\d",
    "\\d trades",
    "\\c lake_sealed",
    "\\?",
    "? what is here",
    "? login",
    "/help trades",
    "/man trades",
    "/dialect kusto",
    "/clear",
    "help trades",
    "man trades",
    "exit",
    "quit;",
    "logout",
    "q",
    ":q",
    ".",
    `source ${file}`,
    `@${file}`,
  ]
  for (const may of ["author", "judge"])
    await Promise.all(
      commands.map(async (command) => {
        const got = await ask(may, [command, "--format", "TSV"])
        assert.deepEqual([got.code, got.text], [1, ""], `${may}: ${command}`)
        assert.match(got.err, /SYNTAX_ERROR/, `${may}: ${command}`)
        assert.doesNotMatch(got.err, /the file was read/, command)
        for (const password of Object.values(PASSWORDS))
          assert.ok(!got.err.includes(password), `${may}: ${command}`)
      })
    )
  assert.ok(!existsSync(mark), "a command ran on the server")
  // Nor does a statement bring rows of a file of the machine.
  for (const may of ["author", "judge"]) {
    const sent = await answer(
      join(folder, "logins", may),
      requestOf(`INSERT INTO lake.trades FROM INFILE '${file}' FORMAT TSV`)
    )
    assert.equal(sent.code, 1)
    assert.doesNotMatch(unpacked(sent.stdout), /the file was read/)
  }
})

test("no purpose, question or value is taken as an option of a program on the server", async () => {
  // A program reads a word that begins with a dash as an option of its own, also where the value of another
  // option is due. ClickHouse's client has some that run a command or read a file as the user of the
  // machine, and curl, which carries the question, has too.
  const mark = join(folder, "option-ran")
  const file = join(folder, "option.sql")
  writeFileSync(file, "SELECT 'the file was read'")
  const hostile = [
    `--pager=sh -c 'touch ${mark}; cat'`,
    `--pager=touch ${mark}`,
    "-hmade-up-host.invalid",
    "--host=made-up-host.invalid",
    "--user=loader",
    `--queries-file=${file}`,
    "--config-file=/dev/null",
    "--format=Null",
    `--output ${mark}`,
    `-o${mark}`,
    `--config ${file}`,
    `x" \n output = "${mark}`,
    "--",
    "-",
  ]
  const logins = join(folder, "logins", "author")
  for (const word of hostile) {
    // As the purpose it is the purpose, and the server says so.
    const asPurpose = await answer(
      logins,
      requestOf("SELECT getSetting('log_comment') AS purpose", {
        purpose: word,
        format: "JSONEachRow",
      })
    )
    assert.ok(
      !existsSync(mark),
      `the purpose ${word} ran as a command on the server`
    )
    assert.equal(
      asPurpose.code,
      0,
      `purpose ${word}: ${unpacked(asPurpose.stdout)}`
    )
    assert.deepEqual(JSON.parse(unpacked(asPurpose.stdout)), { purpose: word })
    // As a value it is the value.
    const asValue = await answer(
      logins,
      requestOf("SELECT {v:String} AS v", {
        format: "JSONEachRow",
        values: [`v=${word}`],
      })
    )
    assert.equal(asValue.code, 0, `value ${word}: ${unpacked(asValue.stdout)}`)
    assert.deepEqual(JSON.parse(unpacked(asValue.stdout)), { v: word })
    // As the head of a question it is SQL: a comment after two dashes, and otherwise a mistake.
    const asQuestion = await answer(logins, requestOf(`${word}\nSELECT 1`))
    assert.deepEqual(
      [
        asQuestion.code,
        unpacked(asQuestion.stdout).replace(/^Code: 62\b[^]*/, "SYNTAX_ERROR"),
      ],
      word.startsWith("--") ? [0, "1\n"] : [1, "SYNTAX_ERROR"],
      `question ${word}`
    )
    // Alone it is a question without a statement. Whatever the server says to that, no file is read.
    const alone = await answer(logins, requestOf(word))
    assert.notEqual(alone.code, 2, `question ${word} alone`)
    assert.doesNotMatch(unpacked(alone.stdout), /the file was read/)
  }
  // A request without a question asks nothing, and takes none from the input, which a session has.
  for (const nothing of ["", " ", "-- only a comment"]) {
    const empty = await answer(logins, requestOf(nothing), {
      input: "SELECT 'the input was read'",
    })
    assert.notEqual(empty.code, 2, `the question "${nothing}"`)
    assert.doesNotMatch(unpacked(empty.stdout), /the input was read/)
  }
  // The client has signs of its own for a person at its prompt. In a question they run nothing.
  for (const sign of [
    `!touch ${mark}`,
    `\\! touch ${mark}`,
    `!touch ${mark}; SELECT 1`,
  ])
    assert.notEqual((await answer(logins, requestOf(sign))).code, 2, sign)
  // The same through the whole way, as both logins: `lake`, the session's document and the program.
  for (const may of ["author", "judge"]) {
    const purpose = hostile[0]
    const got = await ask(
      may,
      [
        "SELECT currentUser() AS login, getSetting('log_comment') AS purpose",
        "--format",
        "JSONEachRow",
      ],
      { purpose }
    )
    assert.equal(got.code, 0, got.err)
    assert.deepEqual(JSON.parse(got.text), { login: may, purpose })
  }
  assert.ok(
    !existsSync(mark),
    "a word of a request ran as a command on the server"
  )
  // A question may begin with a comment, as the files of ../reference/sql do.
  const commented = await ask("author", [
    "-- why this is asked\nSELECT 1",
    "--format",
    "TSV",
  ])
  assert.deepEqual([commented.code, commented.text], [0, "1\n"], commented.err)
  const option = await ask("author", ["SELECT 1", "--pager=cat"])
  assert.equal(option.code, 64)
})

test("the answer is a table with its names, another format, or a Parquet file with the same rows", async () => {
  const sql =
    "SELECT ticker, count() AS trades, sum(qty) AS contracts FROM lake.trades GROUP BY ticker ORDER BY ticker"
  const named = await ask("author", [sql])
  assert.equal(named.code, 0, named.err)
  const [head, ...lines] = named.text.trimEnd().split("\n")
  assert.equal(head, "ticker\ttrades\tcontracts")
  assert.ok(lines.length > 2, named.text)
  const json = await ask("author", [sql, "--format", "JSONCompactEachRow"])
  assert.deepEqual(
    json.text
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line).map(String)),
    lines.map((line) => line.split("\t"))
  )
  const file = join(folder, "answer.parquet")
  const saved = await ask("author", [sql, "--parquet", file])
  assert.deepEqual([saved.code, saved.text], [0, ""])
  assert.equal(
    execFileSync(
      clickhouse,
      [
        "local",
        "--path",
        join(folder, "local"),
        "--query",
        `SELECT * FROM file('${file}', 'Parquet') ORDER BY ticker FORMAT TSVWithNames`,
      ],
      { encoding: "utf8" }
    ),
    named.text
  )
  const both = await ask("author", [sql, "--parquet", file, "--format", "TSV"])
  assert.equal(both.code, 64)
  // ClickHouse's client would drop this without a word. `lake ask` says what to write.
  const inside = await ask("author", [`${sql} format JSONEachRow;`])
  assert.equal(inside.code, 64)
  assert.match(inside.err, /--format <name>/)
})

test("a read says what it is for before it is sent, and the server logs it with its login", async () => {
  const calls = join(folder, "calls")
  for (const purpose of [null, "", "x".repeat(19), ` ${"x".repeat(19)} `]) {
    const got = await ask("author", ["SELECT 1"], {
      purpose,
      env: { MADE_UP_CALLS: calls },
    })
    assert.equal(got.code, 64, `purpose "${purpose}"`)
    assert.match(got.err, /--purpose/)
  }
  assert.ok(!existsSync(calls), "nothing was sent")
  const named = await ask("author", ["SELECT count() FROM lake.trades"], {
    purpose: null,
    env: { LAKE_PURPOSE: `${PURPOSE}, by its other name` },
  })
  assert.equal(named.code, 0, named.err)
  await ask("judge", ["SELECT count() FROM lake.quotes"], {
    purpose: `${PURPOSE}, as judge`,
  })
  await ask("author", ["SELECT count() FROM lake_sealed.trades"], {
    purpose: `${PURPOSE}, refused`,
  })
  await boss("SYSTEM FLUSH LOGS")
  assert.deepEqual(
    (
      await boss(
        `SELECT login, purpose, query, error != '' FROM lake_log.reads
         WHERE purpose LIKE '${PURPOSE}, %' AND query LIKE 'SELECT count() FROM lake%'
         ORDER BY purpose FORMAT JSONCompactEachRow`
      )
    )
      .split("\n")
      .map((line) => JSON.parse(line).map(String)),
    [
      ["judge", `${PURPOSE}, as judge`, "SELECT count() FROM lake.quotes", "0"],
      [
        "author",
        `${PURPOSE}, by its other name`,
        "SELECT count() FROM lake.trades",
        "0",
      ],
      [
        "author",
        `${PURPOSE}, refused`,
        "SELECT count() FROM lake_sealed.trades",
        "1",
      ],
    ]
  )
})

test("a question that fails says why, and an answer that is too large or cut is no answer", async () => {
  const wrong = await ask("author", ["SELECT nothing FROM lake.trades"])
  assert.equal(wrong.code, 1)
  assert.equal(wrong.text, "")
  assert.match(wrong.err, /UNKNOWN_IDENTIFIER/)
  // It fails after its first rows were on their way: none of them is given.
  const late = await ask("author", [
    "SELECT throwIf(number = 200000, 'late') FROM numbers(300000)",
  ])
  assert.deepEqual([late.code, late.text], [1, ""])
  assert.match(late.err, /late[^]*FUNCTION_THROW_IF/)
  // The same long after ClickHouse said that all is well: its message comes, and no row of the answer.
  const later = await ask("author", [
    "SELECT throwIf(number = 20000000, 'much later') FROM numbers(30000000)",
  ])
  assert.deepEqual([later.code, later.text], [1, ""])
  assert.match(later.err, /^Code: 395\. [^\n]*much later[^\n]*\n$/)
  const nobody = await ask("author", ["SELECT 1"], {
    env: { CLICKHOUSE_URL: `http://127.0.0.1:${await freePort()}` },
  })
  assert.deepEqual([nobody.code, nobody.text], [1, ""])
  assert.match(nobody.err, /ClickHouse gave no whole answer[^]*connect/)
  const large = await ask("author", ["SELECT number FROM numbers(100000)"], {
    env: { LAKE_ASK_MAX_BYTES: "1000" },
  })
  assert.deepEqual([large.code, large.text], [1, ""])
  assert.match(large.err, /larger than 1000 bytes/)
  const fits = await ask("author", ["SELECT number FROM numbers(100)"], {
    env: { LAKE_ASK_MAX_BYTES: "1000" },
  })
  assert.equal(fits.code, 0, fits.err)
  const cut = await ask("author", ["SELECT number FROM numbers(100000)"], {
    env: { MADE_UP_CUT: "1" },
  })
  assert.deepEqual([cut.code, cut.text], [2, ""])
  assert.match(cut.err, /No whole answer/)
  const binary = await ask("author", [
    "SELECT randomString(100000) AS s FROM numbers(20)",
    "--format",
    "RowBinary",
  ])
  assert.equal(binary.code, 0, binary.err)
  assert.ok(binary.out.length > 2_000_000, `${binary.out.length} bytes`)
})

test("a question ends with its asker", async () => {
  const sql =
    "SELECT max(number) FROM numbers(1000000000000000) WHERE number % 7 = 8"
  const running = () =>
    boss(
      `SELECT count() FROM system.processes WHERE user = 'judge' AND startsWith(query, '${sql}')`
    )
  const until = async (count) => {
    for (let tries = 0; (await running()) !== count; tries++) {
      assert.ok(tries < 600, `never ${count} of the question on the server`)
      await sleep(50)
    }
  }
  const asker = spawn(join(here, "answer.sh"), [requestOf(sql)], {
    env: {
      PATH: process.env.PATH,
      CLICKHOUSE_URL: url,
      LAKE_LOGINS: join(folder, "logins", "judge"),
      LAKE_SEALED: machineList,
    },
    detached: true,
    stdio: "ignore",
  })
  await until("1")
  process.kill(-asker.pid, "SIGKILL")
  await until("0")
})

test("on the server itself the same command asks as author, without AWS", async () => {
  // As root it goes through `runuser`, and otherwise the user's own rights decide.
  const got = await ask("", ["SELECT currentUser()", "--format", "TSV"], {
    env: {
      LAKE_LOGINS: join(folder, "logins", "author"),
      LAKE_SEALED: machineList,
    },
  })
  assert.deepEqual([got.code, got.text], [0, "author\n"], got.err)
  const missing = await ask("", ["SELECT 1"], {
    env: { PATH: `${join(folder, "empty")}:/usr/bin:/bin` },
  })
  assert.equal(missing.code, 64)
  assert.match(missing.err, /Session Manager plugin/)
  const other = await run(join(here, "lake"), ["health"]).catch(
    (error) => error
  )
  assert.equal(other.code, 64)
})

// What the test puts in for the `{name:Type}` of a question. The made-up frames are of 1 January 2030,
// and their copies of 1 January 2026 are old enough for `author`.
const PARAMETERS = {
  day: "2026-01-01",
  ticker: "KXMADEUP-30JAN01-T1",
  at: "2026-01-01 00:10:00",
  index: "MADEUP_RTI",
}

test("the eleven questions of ../README.md run as author on the made-up rows, and each gives rows", async () => {
  const readme = readFileSync(join(lake, "README.md"), "utf8")
  const questions = [
    ...readme.matchAll(/^### (\d+)\. ([^\n]+)\n[^]*?```sql\n([^]*?)```/gm),
  ].map(([, number, title, sql]) => ({ number: Number(number), title, sql }))
  assert.deepEqual(
    questions.map(({ number }) => number),
    [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    "eleven questions, each `### <n>. <question>` with one block of sql"
  )
  assert.equal(readme.match(/```sql/g).length, 11)
  await Promise.all(
    questions.map(async ({ number, title, sql }) => {
      const names = [...sql.matchAll(/\{(\w+):/g)].map(([, name]) => name)
      for (const name of names)
        assert.ok(name in PARAMETERS, `${number}: {${name}} has no value here`)
      const args = [...new Set(names)].map(
        (name) => `--param_${name}=${PARAMETERS[name]}`
      )
      const got = await ask("author", [sql, ...args])
      assert.equal(got.code, 0, `${number}. ${title}\n${got.err}`)
      const lines = got.text.trimEnd().split("\n")
      assert.ok(lines.length >= 2, `${number}. ${title}: no row\n${got.text}`)
      // The full book of 00:00:00.003 has 333 contracts at the price of our order, and a change adds 12.
      if (number === 11) {
        const [names, ...rows] = lines.map((line) => line.split("\t"))
        const waited = rows.map((row) => row[names.indexOf("waited")])
        assert.deepEqual(waited, ["345"], got.text)
      }
      assert.ok(
        !/\bfrom\s+(?!lake\.|system\.columns|\(\s*select\s)/i.test(sql),
        `${number}: it names its table as lake.<table>`
      )
    })
  )
})

test("the questions of the variables run as judge, who gets the held rows, and say which login asks", async () => {
  const folderOf = join(lake, "../../packages/live/src/variables/lake")
  const question = (name, parameters) =>
    ask(
      "judge",
      [
        ...["-", "--format", "JSONEachRow"],
        ...Object.entries(parameters).map(
          ([key, value]) => `--param_${key}=${value}`
        ),
      ],
      { input: readFileSync(join(folderOf, `${name}.sql`), "utf8") }
    )
  const hour = {
    from_ns: `${Date.UTC(2030, 0, 1)}000000`,
    until_ns: `${Date.UTC(2030, 0, 1, 1)}000000`,
  }
  // As the loader writes them: an object for each file and table. Without a row there is none.
  const files = (
    await boss("SELECT src_key FROM lake.loaded_fast ORDER BY src_key")
  ).split("\n")
  for (const key of files) {
    const [, node, folder, stream, ns] =
      /node=([^/]+)\/(.+)\/stream=([^/]+)\/(\d+)/.exec(key)
    for (const table of stream.startsWith("books-")
      ? ["book_changes", "book_full", "notes"]
      : stream === "trades"
        ? ["trades", "notes"]
        : stream === "index"
          ? ["index_1s"]
          : []) {
      const rows = `FROM lake.${table}_fast WHERE src_key = '${key}'`
      if ((await boss(`SELECT count() ${rows}`)) !== "0")
        await boss(
          `INSERT INTO FUNCTION s3(${parquet("v1", table, `${folder}/${stream}.${node}.${ns}.parquet`)}) SELECT * ${rows}`
        )
    }
  }
  for (const [name, asset, tables] of [
    [
      "market-rows",
      "KXMADEUP",
      ["book_changes", "book_full", "notes", "trades"],
    ],
    ["index-rows", "MADEUP_RTI", ["index_1s"]],
    ["life-rows", "KXMADEUP", ["life", "notes"]],
  ]) {
    const got = await question(name, { asset, ...hour })
    assert.equal(got.code, 0, `${name}\n${got.err}`)
    const rows = got.text
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line))
    assert.deepEqual(
      [...new Set(rows.map(({ table }) => table))].toSorted(),
      tables
    )
    // Numbers of 64 bits come as numbers: `parseLakeRow` is there for that.
    assert.equal(typeof rows[0].recv_ns, "number")
  }
  const check = async () => {
    const got = await question("day-check", {
      day: "2030-01-01",
      day_before: "2029-12-31",
      minutes_from: "2029-12-31/hour=23",
    })
    assert.equal(got.code, 0, got.err)
    return JSON.parse(got.text)
  }
  const whole = { login: "judge", hidden: 0, minute_hours: 0 }
  assert.deepEqual(await check(), whole)
  // Two files of one hour, the last hour, the evening before and the same hour of the day, and three that do not count.
  const bars = [
    ...["2030-01-01/hour=05", "2030-01-01/hour=05", "2030-01-01/hour=23"],
    ...["2029-12-31/hour=23", "2029-12-31/hour=22", "2030-01-02/hour=00"],
  ].map(
    (hour, i) => `('rest/v1/date=${hour}/stream=past-candles/${i}.tsv.zst')`
  )
  bars.push(`('rest/v1/date=2030-01-01/hour=07/stream=past-trades/1.tsv.zst')`)
  await boss(`INSERT INTO lake.loaded_fast (src_key) VALUES ${bars.join()}`)
  assert.deepEqual(await check(), { ...whole, minute_hours: 3 })
  const hide = (day) =>
    boss(
      `INSERT INTO lake_load.unsorted VALUES ('tape/v1/node=a/date=${day}/hour=00/stream=trades/1.tsv.zst')`
    )
  try {
    await hide("2030-01-02")
    assert.equal((await check()).hidden, 0)
    await hide("2029-12-31")
    assert.equal((await check()).hidden, 1)
  } finally {
    await boss("TRUNCATE TABLE lake_load.unsorted")
  }
})
