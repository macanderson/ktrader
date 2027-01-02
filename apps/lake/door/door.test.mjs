// Proves the lake's door: `author` gets no held-back row and no sealed one through any table, view or
// the s3() function, `judge` gets the held-back ones, and every read is logged with its purpose.
//
// Run: node --test apps/lake/door/door.test.mjs, with the ClickHouse of ../sql/clickhouse-version.txt
// on the path or named in CLICKHOUSE. It starts a server of its own on made-up rows, about 20 seconds.
// Parts: 1 what the contract says, 2 a made-up lake, 3 asking, 4 the tests.
//
// The contract: `notes/platform/all-data/SPEC.md` of ktrader-data, "The door". Part 1 says it a second
// time on purpose, so a change of the door that opens a table fails here until this file agrees.
//
// The door is the program that DOOR names, otherwise door.sh beside this file.
import assert from "node:assert/strict"
import { execFile, spawn } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { after, before, test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import { madeUpS3 } from "./made-up-s3.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const clickhouse = process.env.CLICKHOUSE ?? "clickhouse"
const door = process.env.DOOR ?? join(here, "door.sh")

// 1 What the contract says ------------------------------------------------------------------------

const HELD = [
  "book_changes",
  "book_full",
  "quotes",
  "perp_changes",
  "perp_full",
  "perp_quotes",
  "under_book",
  "under_orders",
  "poly_book_changes",
  "poly_book_full",
  "poly_quotes",
  "second",
  "notes",
]
const OPEN = [
  "trades",
  "perp_trades",
  "under_trades",
  "poly_trades",
  "candles_1m",
  "index_1s",
  "index_5hz",
  "life",
  "poly_life",
  "poly_markets",
  "ref_series",
  "ref_events",
  "ref_markets",
  "ref_milestones",
  "ref_live",
  "match",
  "loaded",
]
// In neither list of the contract, so held.
const UNNAMED = "a_table_of_tomorrow"
const PURPOSE = "issue 251: the test of the door"

// 2 A made-up lake ----------------------------------------------------------------------------------
// Each table has a fast part and an older part on S3, and a view of the table's name over both. Every
// row says in `extra`, a column that all tables have, what it is: `open`, `held` or `sealed`.

const PASSWORDS = {
  boss: "made-up-boss",
  author: "made-up-author",
  judge: "made-up-judge",
  loader: "made-up-loader",
}
const DAY = 86_400_000
const HOLD = 28
let folder, server, s3, url, port, today

const freePort = () =>
  new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => done(port))
    })
  })

/** A moment of a UTC day that lies `days` before today, in ns, as SQL. `of` is a share of the day. */
const momentOf = (days, of) =>
  `toUInt64(${today - days * DAY + Math.floor(of * (DAY - 1))}) * 1000000`

// The days next to the edge, at their first and last moment: the hold opens whole days.
const rows = (mark) =>
  mark === "sealed"
    ? [[HOLD + 30, 0.5, "sealed"]]
    : [
        [HOLD + 30, 0.5, "open"],
        [HOLD + 1, 0, "open"],
        [HOLD + 1, 1, "open"],
        [HOLD, 0, "held"],
        [HOLD, 1, "held"],
        [0, 0, "held"],
      ]
const selectRows = (mark) =>
  rows(mark)
    .map(
      ([days, of, extra]) =>
        `SELECT ${momentOf(days, of)} AS recv_ns, 'T' AS ticker, '${extra}' AS extra`
    )
    .join(" UNION ALL ")

const parquet = (kind, table) =>
  `'${s3.address}/lake/${kind}/${table}/date=2030-01-01/hour=00/a.parquet', 'k', 's', 'Parquet'`

async function makeTable(database, table, kind, mark) {
  const columns = "(recv_ns UInt64, ticker String, extra String)"
  const name = `${database}.${table}`
  await boss(
    `CREATE TABLE ${name}_fast ${columns} ENGINE = MergeTree ORDER BY (ticker, recv_ns)`
  )
  await boss(`INSERT INTO ${name}_fast ${selectRows(mark)}`)
  await boss(
    `INSERT INTO FUNCTION s3(${parquet(kind, table)}) ${selectRows(mark)}`
  )
  await boss(
    `CREATE TABLE ${name}_older ${columns} ENGINE = S3(${parquet(kind, table)})`
  )
  await boss(
    `CREATE VIEW ${name} SQL SECURITY INVOKER AS SELECT recv_ns, ticker, extra FROM ${name}_fast UNION ALL SELECT recv_ns, ticker, extra FROM ${name}_older`
  )
}

async function applyDoor(hold) {
  const { HOLD_DAYS: _, ...env } = process.env
  return await promisify(execFile)(door, {
    env: {
      ...env,
      CLICKHOUSE: clickhouse,
      CLICKHOUSE_PORT: port,
      CLICKHOUSE_USER: "boss",
      CLICKHOUSE_PASSWORD: PASSWORDS.boss,
      AUTHOR_PASSWORD: PASSWORDS.author,
      JUDGE_PASSWORD: PASSWORDS.judge,
      LOADER_PASSWORD: PASSWORDS.loader,
      ...(hold === undefined ? {} : { HOLD_DAYS: String(hold) }),
    },
  })
}

before(async () => {
  // The rows lie around midnight UTC, so the day must not end while the tests run.
  const left = DAY - (Date.now() % DAY)
  if (left < 120_000) await sleep(left + 1000)
  today = Math.floor(Date.now() / DAY) * DAY

  folder = mkdtempSync(join(tmpdir(), "lake-door-"))
  mkdirSync(join(folder, "s3"))
  s3 = await madeUpS3(join(folder, "s3"))
  const [http, tcp] = [await freePort(), await freePort()]
  url = `http://127.0.0.1:${http}/`
  port = String(tcp)
  // What the package's own config.xml has and matters here: the four switches of access.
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
      <text_log><database>system</database><table>text_log</table><flush_interval_milliseconds>3600000</flush_interval_milliseconds></text_log>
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
      await fetch(`${url}ping`).then(
        (r) => r.ok,
        () => false
      )
    )
      break
    await sleep(100)
  }

  await boss("CREATE DATABASE lake")
  await boss("CREATE DATABASE lake_sealed")
  await Promise.all(
    [...HELD, ...OPEN, UNNAMED].map((table) =>
      makeTable("lake", table, "v1", "all")
    )
  )
  await makeTable("lake_sealed", "trades", "v1-sealed", "sealed")
  await boss(
    "CREATE VIEW lake.both SQL SECURITY INVOKER AS SELECT * FROM lake.quotes UNION ALL SELECT * FROM lake.poly_quotes"
  )
  // A mistake that somebody will make: this kind of view reads with its maker's rights.
  await boss(
    "CREATE VIEW lake.past_the_door DEFINER = boss SQL SECURITY DEFINER AS SELECT * FROM lake.book_full_fast"
  )
  await applyDoor(HOLD)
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

// 3 Asking ------------------------------------------------------------------------------------------

async function ask(login, sql, purpose = PURPOSE) {
  const response = await fetch(
    `${url}?log_comment=${encodeURIComponent(purpose)}`,
    {
      method: "POST",
      body: sql,
      headers: {
        "X-ClickHouse-User": login,
        "X-ClickHouse-Key": PASSWORDS[login],
      },
    }
  )
  const text = (await response.text()).trim()
  return { ok: response.ok && !/DB::Exception/.test(text), text }
}

async function boss(sql) {
  const { ok, text } = await ask("boss", sql)
  assert.ok(ok, `${sql}\n${text}`)
  return text
}

/** How many rows of each mark a login gets from a table. `refused`: the server gave none at all. */
async function marks(login, table) {
  const { ok, text } = await ask(
    login,
    `SELECT extra, count() FROM ${table} GROUP BY extra ORDER BY extra FORMAT TSV`
  )
  if (!ok) return "refused"
  return Object.fromEntries(
    text === ""
      ? []
      : text.split("\n").map((line) => {
          const [mark, count] = line.split("\t")
          return [mark, Number(count)]
        })
  )
}

/** Every table and view with rows of the lake, whatever it is called, as the server lists them. */
async function relations() {
  const text = await boss(
    `SELECT DISTINCT concat(database, '.', table) FROM system.columns
     WHERE name = 'extra' AND database NOT IN ('system', 'INFORMATION_SCHEMA', 'information_schema')
     ORDER BY 1 FORMAT TSV`
  )
  return text.split("\n")
}
const isSealed = (relation) => relation.startsWith("lake_sealed.")
const isOpen = (relation) =>
  OPEN.includes(relation.replace(/^lake\./, "").replace(/_(fast|older)$/, ""))
const isUnion = (relation) => !/_(fast|older)$/.test(relation)

// 4 The tests ---------------------------------------------------------------------------------------

test("author gets no held-back and no sealed row through any table or view, and every open one", async () => {
  const all = await relations()
  assert.ok(all.length > 90, `only ${all.length} tables and views`)
  for (const relation of all) {
    const got = await marks("author", relation)
    if (relation === "lake.past_the_door") {
      assert.ok(got === "refused" || !got.held, relation)
    } else if (isSealed(relation)) {
      assert.equal(got, "refused", relation)
    } else {
      const parts = relation === "lake.both" ? 4 : isUnion(relation) ? 2 : 1
      const want = { open: 3 * parts }
      if (isOpen(relation)) want.held = 3 * parts
      assert.deepEqual(got, want, relation)
    }
  }
})

test("judge gets the held-back rows of every table and view, and no sealed one", async () => {
  for (const relation of await relations()) {
    if (relation === "lake.past_the_door") continue
    const got = await marks("judge", relation)
    if (isSealed(relation)) {
      assert.equal(got, "refused", relation)
      continue
    }
    const parts = relation === "lake.both" ? 4 : isUnion(relation) ? 2 : 1
    assert.deepEqual(got, { open: 3 * parts, held: 3 * parts }, relation)
  }
})

test("loader gets the sealed rows too", async () => {
  assert.deepEqual(await marks("loader", "lake_sealed.trades"), { sealed: 2 })
  assert.deepEqual(await marks("loader", "lake.book_full"), {
    open: 6,
    held: 6,
  })
})

test("author and judge read no file themselves, by s3() or another way", async () => {
  const files = ["v1", "v1-sealed"].flatMap((kind) => [
    `s3(${parquet(kind, "trades")})`,
    `s3(${parquet(kind, "trades").replaceAll("2030-01-01", "*")})`,
    `url('${s3.address}/lake/${kind}/trades/date=2030-01-01/hour=00/a.parquet', 'Parquet')`,
  ])
  const own = [
    `file('a.parquet', 'Parquet')`,
    `remote('127.0.0.1', 'lake', 'book_full', 'boss', '${PASSWORDS.boss}')`,
    "system.query_log",
    "system.parts",
  ]
  // The same files do open for whoever has the right: otherwise a refusal below would prove nothing.
  assert.match(await boss(`SELECT count() FROM ${files[0]}`), /^6$/)
  assert.match(await boss(`SELECT count() FROM ${files[3]}`), /^1$/)
  for (const login of ["author", "judge"])
    for (const source of [...files, ...own]) {
      const { ok, text } = await ask(login, `SELECT * FROM ${source}`)
      assert.ok(!ok, `${login}: ${source}`)
      assert.match(text, /ACCESS_DENIED|UNKNOWN_TABLE|READONLY/, source)
    }
  // Three locks hold those shut, so one that is missing would not show above: `readonly`, and two rights.
  const rights = await boss(
    `SELECT DISTINCT access_type FROM system.grants
     WHERE user_name IN ('author', 'judge') OR role_name != '' FORMAT TSV`
  )
  assert.equal(rights, "SELECT")
})

test("no function, condition or error message tells author what a held-back row holds", async () => {
  for (const table of ["book_full", "book_full_fast", "book_full_older"]) {
    const { ok, text } = await ask(
      "author",
      `SELECT count() FROM lake.${table} WHERE throwIf(extra = 'held', 'it is there') = 0`
    )
    assert.ok(ok, `lake.${table}: ${text}`)
  }
  for (const source of [
    "merge('lake', '^book_full')",
    "view(SELECT * FROM lake.book_full)",
    "(SELECT * FROM lake.book_full_fast FINAL)",
  ]) {
    const got = await marks("author", source)
    assert.ok(got === "refused" || !got.held, source)
  }
  const index = await ask(
    "author",
    "SELECT * FROM mergeTreeIndex('lake', 'book_full_fast')"
  )
  assert.ok(!index.ok, index.text)
})

test("author and judge write nothing", async () => {
  for (const login of ["author", "judge"])
    for (const sql of [
      "INSERT INTO lake.trades_fast SELECT 1, 'T', 'open'",
      "ALTER TABLE lake.trades_fast DELETE WHERE 1",
      "DROP TABLE lake.trades_fast",
      "CREATE TABLE lake.own (a UInt8) ENGINE = Memory",
      `CREATE USER ${login}2`,
      "GRANT SELECT ON *.* TO author",
      `DROP ROW POLICY IF EXISTS hold ON lake.book_full_fast`,
      `INSERT INTO FUNCTION s3(${parquet("v1", "own")}) SELECT 1`,
    ]) {
      const { ok } = await ask(login, sql)
      assert.ok(!ok, `${login}: ${sql}`)
    }
})

test("a table that came after the door is shut until the door runs again", async () => {
  await makeTable("lake", "came_later", "v1", "all")
  for (const login of ["author", "judge"])
    for (const part of ["", "_fast", "_older"])
      assert.equal(await marks(login, `lake.came_later${part}`), "refused")
  await applyDoor(HOLD)
  assert.deepEqual(await marks("author", "lake.came_later"), { open: 6 })
  assert.deepEqual(await marks("judge", "lake.came_later"), {
    open: 6,
    held: 6,
  })
})

test("a read without a purpose of 20 characters is refused, on open tables too", async () => {
  for (const login of ["author", "judge"])
    for (const table of ["lake.trades", "lake.book_full", "lake.index_1s_fast"])
      for (const purpose of ["", "x".repeat(19), " ".repeat(30)]) {
        const { ok } = await ask(login, `SELECT * FROM ${table}`, purpose)
        assert.ok(!ok, `${login} read ${table} for "${purpose}"`)
      }
  const { ok, text } = await ask(
    "author",
    "SELECT * FROM lake.trades",
    "x".repeat(20)
  )
  assert.ok(ok, text)
})

test("every read is logged with its login and its purpose, refused ones too, and nobody switches that off", async () => {
  const refused = `SELECT * FROM s3(${parquet("v1", "trades")})`
  await ask("author", "SELECT count() FROM lake.trades", `${PURPOSE}, a`)
  await ask("judge", "SELECT count() FROM lake.book_full", `${PURPOSE}, b`)
  await ask("author", refused, `${PURPOSE}, c`)
  for (const login of ["author", "judge"])
    for (const off of [
      "log_queries = 0",
      "log_queries_probability = 0",
      "log_queries_min_query_duration_ms = 100000",
      "log_queries_min_type = 'EXCEPTION_WHILE_PROCESSING'",
      "log_queries_cut_to_length = 1",
    ]) {
      const { ok } = await ask(
        login,
        `SELECT count() FROM lake.trades SETTINGS ${off}`
      )
      assert.ok(!ok, `${login}: ${off}`)
    }
  await boss("SYSTEM FLUSH LOGS query_log")
  const reads = await boss(
    "SELECT concat(database, '.', name) FROM system.tables WHERE name = 'reads' FORMAT TSV"
  )
  assert.match(reads, /^\w+\.reads$/, "one table `reads`")
  for (const login of ["author", "judge"])
    assert.ok(!(await ask(login, `SELECT * FROM ${reads}`)).ok, login)
  const { ok, text } = await ask(
    "loader",
    `SELECT login, purpose, query, rows_given, error != '' FROM ${reads}
     WHERE purpose LIKE '${PURPOSE}, %' ORDER BY purpose FORMAT JSONCompactEachRow`
  )
  assert.ok(ok, text)
  assert.deepEqual(
    text.split("\n").map((line) => JSON.parse(line).map(String)),
    [
      ["author", `${PURPOSE}, a`, "SELECT count() FROM lake.trades", "1", "0"],
      [
        "judge",
        `${PURPOSE}, b`,
        "SELECT count() FROM lake.book_full",
        "1",
        "0",
      ],
      // ClickHouse leaves the key of a file out of its log.
      [
        "author",
        `${PURPOSE}, c`,
        refused.replace("'s', 'Parquet'", "'[HIDDEN]', 'Parquet'"),
        "0",
        "1",
      ],
    ]
  )
})

test("the log is copied to the bucket, and a second copy holds the first one too", async () => {
  // A stand-in for `aws s3 cp <options> <file> s3://<bucket>/<key>`.
  const program = join(folder, "aws")
  writeFileSync(
    program,
    `#!/bin/bash\n[[ $1 == s3 && $2 == cp ]] && curl -sSf --noproxy '*' -T "$4" "${s3.address}/\${5#s3://}"\n`,
    { mode: 0o755 }
  )
  const copy = () =>
    promisify(execFile)(join(here, "log.sh"), {
      env: {
        ...process.env,
        CLICKHOUSE: clickhouse,
        CLICKHOUSE_PORT: port,
        CLICKHOUSE_USER: "loader",
        CLICKHOUSE_PASSWORD: PASSWORDS.loader,
        PATH: `${folder}:${process.env.PATH}`,
        LAKE_BUCKET: "lake",
      },
    })
  const copied = () =>
    boss(
      `SELECT purpose, count() FROM s3('${s3.address}/lake/log/reads/date=${new Date(today).toISOString().slice(0, 10)}/*.parquet', 'Parquet')
       WHERE purpose LIKE 'a read to be copied%' GROUP BY purpose ORDER BY purpose FORMAT TSV`
    )
  const sql = "SELECT count() FROM lake.trades"
  await ask("author", sql, "a read to be copied, 1")
  await copy()
  assert.equal(await copied(), "a read to be copied, 1\t1")
  await ask("judge", sql, "a read to be copied, 2")
  await copy()
  assert.equal(
    await copied(),
    "a read to be copied, 1\t1\na read to be copied, 2\t1"
  )
})

test("neither the door nor the copy waits for another log of the server than that of the questions", async () => {
  // A flush writes the table of every log that it waits for. This one writes none by itself for an hour.
  const logs = await boss(
    "SELECT name FROM system.tables WHERE database = 'system' AND name IN ('query_log', 'text_log') FORMAT TSV"
  )
  assert.equal(logs, "query_log")
})

test("a kind of table that no policy is known to hold on stays shut, and the door says so", async () => {
  await boss(
    "CREATE TABLE lake.over_others AS lake.book_full_fast ENGINE = Merge('lake', '^book_full_fast$')"
  )
  const { stdout } = await applyDoor(HOLD)
  assert.match(stdout, /lake\.over_others \(Merge\)/)
  assert.match(stdout, /lake\.past_the_door \(View\)/)
  for (const login of ["author", "judge"])
    assert.equal(await marks(login, "lake.over_others"), "refused")
  await boss("DROP TABLE lake.over_others")
})

test("a held table that has no time of its own is shut for author, and the others are not hurt", async () => {
  await boss(
    "CREATE TABLE lake.no_time (extra String) ENGINE = MergeTree ORDER BY extra AS SELECT 'held'"
  )
  await applyDoor(HOLD)
  const { ok, text } = await ask("author", "SELECT count() FROM lake.no_time")
  assert.ok(!ok, `author got ${text}`)
  assert.deepEqual(await marks("judge", "lake.no_time"), { held: 1 })
  assert.notEqual(await marks("author", "lake.quotes"), "refused")
  await boss("DROP TABLE lake.no_time")
})

test("a right that somebody added by hand is gone after the door ran", async () => {
  await boss("GRANT SELECT ON lake_sealed.trades TO author")
  await boss("GRANT READ ON S3 TO judge")
  await applyDoor(HOLD)
  assert.equal(await marks("author", "lake_sealed.trades"), "refused")
  assert.equal(
    await boss(
      // The one right outside `lake`: the names of the files that the policies leave out.
      "SELECT count() FROM system.grants WHERE user_name IN ('author', 'judge') AND (access_type != 'SELECT' OR (database != 'lake' AND NOT (database = 'lake_load' AND table = 'unsorted')))"
    ),
    "0"
  )
})

test("nobody but the loader reads a row of a file that is to be sorted again, in any part of a table", async () => {
  // As the loader makes them: each row with the name of its file.
  const columns =
    "(recv_ns UInt64, src_key LowCardinality(String), extra String)"
  const some = [HOLD + 30, 1]
    .flatMap((days) =>
      ["a", "b"].map(
        (file) =>
          `SELECT ${momentOf(days, 0.5)} AS recv_ns, '${file}' AS src_key, '${file}' AS extra`
      )
    )
    .join(" UNION ALL ")
  const names = ["with_files", "perp_trades_of_files"]
  for (const name of names) {
    await boss(
      `CREATE TABLE lake.${name}_fast ${columns} ENGINE = MergeTree ORDER BY recv_ns AS ${some}`
    )
    await boss(`INSERT INTO FUNCTION s3(${parquet("v1", name)}) ${some}`)
    await boss(
      `CREATE TABLE lake.${name}_older ${columns} ENGINE = S3(${parquet("v1", name)})`
    )
    await boss(
      `CREATE VIEW lake.${name} SQL SECURITY INVOKER AS SELECT * FROM lake.${name}_fast UNION ALL SELECT * FROM lake.${name}_older`
    )
  }
  await applyDoor(HOLD)
  const each = async (login, want, when) => {
    for (const name of names)
      for (const part of ["", "_fast", "_older"]) {
        const times = (part === "" ? 2 : 1) * (login === "author" ? 1 : 2)
        assert.deepEqual(
          await marks(login, `lake.${name}${part}`),
          Object.fromEntries(want.map((file) => [file, times])),
          `${when}: ${login}, lake.${name}${part}`
        )
      }
  }
  const both = async (want, when) => {
    for (const login of ["author", "judge"]) await each(login, want, when)
  }
  await both([], "the door has run and no loader has looked yet")
  // What a loader does at its start, when a file turns out to be shut, and when that file is sorted again.
  const sort = (sql) => boss(sql.replace("unsorted", "lake_load.unsorted"))
  await sort("DELETE FROM unsorted WHERE src_key = ''")
  await both(["a", "b"], "every file is sorted")
  await sort("INSERT INTO unsorted VALUES ('a')")
  await both(["b"], "one file is to be sorted again")
  assert.deepEqual(await marks("loader", "lake.with_files"), { a: 4, b: 4 })
  await applyDoor(HOLD)
  await both(["b"], "the door ran again")
  await sort("DELETE FROM unsorted WHERE src_key = 'a'")
  await both(["a", "b"], "the file is sorted again")
  // Without the right to that table no row comes, and not every row.
  await boss("REVOKE SELECT ON lake_load.unsorted FROM author")
  assert.equal(await marks("author", "lake.with_files_fast"), "refused")
  await applyDoor(HOLD)
})

test("author and judge change nothing of what is to be sorted again", async () => {
  for (const login of ["author", "judge"])
    for (const sql of [
      "INSERT INTO lake_load.unsorted VALUES ('a')",
      "DELETE FROM lake_load.unsorted WHERE 1",
      "TRUNCATE TABLE lake_load.unsorted",
    ])
      assert.ok(!(await ask(login, sql)).ok, `${login}: ${sql}`)
})

test("a held row whose time nobody could read stays shut for author, however long the hold is over", async () => {
  await boss(
    "INSERT INTO lake.notes_fast (recv_ns, ticker, extra) VALUES (0, 'T', 'no time')"
  )
  assert.equal((await marks("author", "lake.notes"))["no time"], undefined)
  assert.equal((await marks("judge", "lake.notes"))["no time"], 1)
  await boss("DELETE FROM lake.notes_fast WHERE recv_ns = 0")
})

// Last: it changes the hold.
test("the hold is as long as the setting says, and without a setting nothing held opens", async () => {
  await applyDoor(HOLD + 1)
  assert.deepEqual(await marks("author", "lake.book_full_fast"), { open: 1 })
  await applyDoor(HOLD - 1)
  assert.deepEqual(await marks("author", "lake.book_full_fast"), {
    open: 3,
    held: 2,
  })
  await assert.rejects(applyDoor(undefined), { code: 78 })
  for (const table of ["lake.book_full_fast", "lake.book_full_older"]) {
    const got = await marks("author", table)
    assert.ok(
      got === "refused" || Object.keys(got).length === 0,
      `${table}: ${JSON.stringify(got)}`
    )
  }
})
