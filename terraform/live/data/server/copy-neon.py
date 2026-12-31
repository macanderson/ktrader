#!/usr/bin/python3
"""Copies the whole database from Neon to S3, and proves that the copy is complete.

One snapshot of the old database serves both the dump and a checksum of every table. The dump is then restored
into an empty database here, and every table has to have the same rows. Only then is it sent to S3.
Prints counts and checksums, never a row. As postgres: ktrader-copy-neon [name of the database to restore into]
"""
import datetime, hashlib, json, os, subprocess, sys, tempfile

import psycopg2

CONF = dict(line.strip().split("=", 1) for line in open("/etc/ktrader/database.conf") if "=" in line)
AWS = ["/usr/local/bin/aws", "--region", CONF["REGION"]]
CHECK = sys.argv[1] if len(sys.argv) > 1 else "neon_check"
if not CHECK.startswith("neon_"):
    sys.exit("The name has to begin with neon_, because a database of that name is dropped first.")


def run(*words, **more):
    return subprocess.run(words, check=True, **more)


def sums(connection):
    """Rows and a checksum of every table, whatever order the rows are in."""
    found = {}
    with connection.cursor() as cursor:
        # The text of a value depends on these.
        cursor.execute("set timezone = 'UTC'; set extra_float_digits = 1; set datestyle = 'ISO'; set bytea_output = 'hex'")
        cursor.execute("""select format('%I.%I', n.nspname, c.relname) from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where c.relkind = 'r' and n.nspname !~ '^pg_' and n.nspname <> 'information_schema' order by 1""")
        for (table,) in cursor.fetchall():
            cursor.execute(f"select count(*), md5(coalesce(string_agg(h, '' order by h), '')) from (select md5(t::text) h from {table} t) x")
            found[table] = list(cursor.fetchone())
        cursor.execute("select format('%I.%I', schemaname, sequencename), last_value from pg_sequences order by 1")
        for name, last in cursor.fetchall():
            found[f"sequence {name}"] = [last]
    return found


secret = run(*AWS, "ssm", "get-parameter", "--with-decryption", "--name", "/ktrader/database/NEON_URL",
             "--query", "Parameter.Value", "--output", "text", capture_output=True, text=True).stdout.strip()
old = psycopg2.connect(secret, sslmode="verify-full", sslrootcert="system")
old.set_session(isolation_level="REPEATABLE READ", readonly=True)
with old.cursor() as cursor:
    cursor.execute("select rolbypassrls from pg_roles where rolname = current_user")
    if not cursor.fetchone()[0]:
        sys.exit("This login does not see every row.")
    cursor.execute("select pg_export_snapshot()")
    snapshot = cursor.fetchone()[0]
    cursor.execute("select rolname, rolcanlogin, rolcreaterole, rolbypassrls from pg_roles where rolname !~ '^pg_'")
    roles = cursor.fetchall()

folder = tempfile.mkdtemp(prefix="neon-", dir="/srv/postgres")
dump = f"{folder}/neondb.dump"
# The address goes in by the environment: a word of the command could be read by others.
parts = old.get_dsn_parameters()
env = {**os.environ, "PGHOST": parts["host"], "PGPORT": parts.get("port", "5432"), "PGUSER": parts["user"],
       "PGPASSWORD": old.info.password, "PGDATABASE": parts["dbname"], "PGSSLMODE": "verify-full", "PGSSLROOTCERT": "system"}
run("pg_dump", "--format=custom", f"--snapshot={snapshot}", f"--file={dump}", env=env)
before = sums(old)
old.close()

here = psycopg2.connect(dbname="postgres")
here.autocommit = True
with here.cursor() as cursor:
    cursor.execute("select rolname from pg_roles")
    known = {name for (name,) in cursor.fetchall()}
    for name, *_ in roles:
        # The copy names them as owners and in its rights. None of them can sign in.
        if name not in known:
            cursor.execute(f'create role "{name}" nologin')
    cursor.execute(f'drop database if exists "{CHECK}"')
    cursor.execute(f'create database "{CHECK}" template template0')
run("pg_restore", "--exit-on-error", f"--dbname={CHECK}", dump)
new = psycopg2.connect(dbname=CHECK)
after = sums(new)
new.close()

wrong = sorted(name for name in before.keys() | after.keys() if before.get(name) != after.get(name))
if wrong:
    sys.exit(f"NOT the same: {', '.join(wrong)}. Nothing was sent. The dump is {dump}.")

stamp = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H-%M-%SZ")
digest = hashlib.sha256(open(dump, "rb").read()).hexdigest()
manifest = f"{folder}/manifest.json"
with open(manifest, "w") as file:
    json.dump({"at": stamp, "sha256": digest, "bytes": os.path.getsize(dump), "tables": before,
               "roles": [dict(zip(("name", "login", "createrole", "bypassrls"), role)) for role in roles]}, file, indent=1)
for file in (dump, manifest):
    run(*AWS, "s3", "cp", "--only-show-errors", "--checksum-algorithm", "SHA256", file, f"s3://{CONF['BUCKET']}/neon/{stamp}/{os.path.basename(file)}")
run("rm", "-r", folder)
tables = [name for name in before if not name.startswith("sequence ")]
print(f"The same in both: {len(tables)} tables, {sum(before[name][0] for name in tables)} rows. neon/{stamp}/ has the copy, sha256 {digest}.")
