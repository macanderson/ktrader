// lake: the loader. It turns the recorders' raw files into Parquet in the lake's bucket and
// into the tables of ClickHouse, and says how far it is.
//
//	lake load           goes on for ever: the newest files first, then the backlog
//	lake rebuild        makes the tables anew from the Parquet in the bucket
//	lake check <date>   a UTC day: raw lines against rows, ends with 1 when they differ
//	lake holes <date>   a UTC day: when each recorder was away, ends with 1 when all were at once
//	lake health         one JSON object, ends with 0 when all is well
//
//	LAKE_SEALED         the list of the series that are kept shut, a file of macanderson/ktrader-data.
//	                    Not named: /etc/ktrader/sealed.tsv. Without the file nothing runs but `health`
//	LAKE_SINCE          the first UTC day of the recorders' files, 2026-12-30 unless set
//	DOCUMENTS_BUCKET    the bucket with our bots' records. Not set: they are not loaded
//	LAKE_BOTS_SINCE     the first UTC day that they are looked for, 2026-12-28 unless set
//	LAKE_PAST_SINCE     the first UTC day that past trades are looked for, 2021-06-30 unless set
//	LAKE_LOCK           the file whose lock `load` and `rebuild` hold, so that one of them runs: lock.go
//
// Files: main.go the commands and settings. sources.go where raw files lie and which tables a
// stream feeds. plan.go which node's files are loaded, fill.go
// what it lacks and another has. seal.go which rows are kept shut, hidden.go which
// nobody reads until they are sorted again.
// twins.go the same for Polymarket's markets, by Kalshi's twins of them.
// tables.go the databases, tables and views. window.go which days lie on the fast disk. load.go a file's way into the lake, step by step,
// and what a start finds of a loader that was killed. pass.go what one round lists and does.
// rebuild.go, check.go, health.go the other three commands. lock.go one writer at a time. clickhouse.go the one way to
// ClickHouse. raw.go a file that a crash cut off.
//
// The loader holds no AWS key and reads no bucket itself: ClickHouse does, with the machine's
// role. `terraform/live/lake/README.md` says what the machine hands to this program.
//
// Decisions of 1 January 2027 (the session that built the loader, for the package S2 of
// `notes/platform/all-data/SPEC.md` in macanderson/ktrader-data). No ADR number: a cloud
// session cannot reserve one. Whoever can runs `node scripts/adr.mjs new` with this
// paragraph and puts the record's path here.
//   - ClickHouse converts: it reads the raw file, runs ../sql and writes the Parquet. One
//     program and one SQL make the rows of the bucket and of the fast tables.
//   - A row's day is the day of its file's folder, in the bucket and on the fast disk. So a
//     file is put in and taken out whole, and a day leaves the fast disk whole.
//   - Before it writes of a file the loader notes that it began, and a start takes away what
//     a file left that began and did not end (load.go). No step has to be safe to repeat.
//   - `trades` is loaded from every node, and each other stream from one node an hour (plan.go).
//     The view `trades` gives one row a trade and `trades_heard` every node's row (tables.go).
//   - A break of a node is every sign that it was away: the notes `gap`, `disconnected` and
//     `stopped`, a file that a crash cut off, and five minutes without a file (plan.go).
//   - The object of a raw file in the bucket is `<stream>.<node>.<raw file's name>.parquet`, with the
//     source in the node's place or before it where it is not the tape (`lakeKey` in sources.go).
//   - The loader notes from which day on each fast table holds its rows (window.go). A wider
//     window is filled from the bucket before the views read from it. A narrower one is noted
//     before its days leave the fast disk, and a window's day is taken from the clock once.
//   - One loader for every recorder: what differs between them stands in sources.go and nowhere else.
//     The SQL of all of them lies in ../sql, where this program embeds it, so each table is defined once.
//   - A market of Polymarket is kept shut as its twins on Kalshi are, by the table `match`, and also
//     while it has none there (twins.go). `match` comes from the raw stream `poly-match` of `tape poly`,
//     because the lake can be made anew from raw files only when they say which twin was known when.
//   - A row is kept shut by each series that one of its texts names, a whole message or `extra`, and when it
//     has to say its market and does not (`table.texts` and `table.untold`, seal.go).
//   - What is kept shut from now on is hidden at once and sorted afterwards (hidden.go).
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// What ends the program with 78: systemd does not start it again (`RestartPreventExitStatus`).
type wrongSetting struct{ said string }

func (w wrongSetting) Error() string { return w.said }

type settings struct {
	clickhouseURL, user, password string
	// tapeBucket: where the tape and `reference` write. marketBucket: where `tape coins`, `tape poly`
	// and `past` write (sources.go).
	lakeBucket, tapeBucket, marketBucket string
	// The app's own documents, where its job `bot-records` writes. Empty: the lake has no `bot_log`.
	documentsBucket string
	region          string
	// Another S3 than Amazon's: `<address>/<bucket>/<key>`. The tests have one.
	s3 string
	// The recorders of the tape, as `TAPE_NODE` names them on their machines.
	nodes []string
	// The first UTC day of the recorders, and the first one that the walk through Kalshi's past
	// can have a file of: apps/lake/past.
	since, pastSince time.Time
	// The day of the first bot.
	botsSince time.Time
	// Files that are converted at the same time.
	workers int
	// How many UTC days the fast tables hold, today included. Older rows are read from Parquet
	// through the same view. The owner's decision 8 of 31 December 2026: the newest 3 to 6
	// months for the tables that a backtest reads most, and the whole order book only as many
	// days as the server's disk holds beside them, set after one day was measured. Nothing is
	// measured yet. So the first is the low end of the owner's range, 92 days, and the second
	// is 0: the book is read from the bucket until the package S6 has measured a day and set
	// LAKE_FAST_DAYS and LAKE_FAST_BOOK_DAYS on the server.
	fastDays, fastBookDays int
	// The file with the list of the series that are kept shut: seal.go.
	sealed string
	// The file whose lock `load` and `rebuild` hold: lock.go.
	lock string
}

// url gives an object's address in the form that ClickHouse's settings tie the role to
// (`terraform/live/lake/server/clickhouse.xml`).
func (s settings) url(bucket, key string) string {
	if s.s3 != "" {
		return strings.TrimSuffix(s.s3, "/") + "/" + bucket + "/" + key
	}
	return fmt.Sprintf("https://%s.s3.%s.amazonaws.com/%s", bucket, s.region, key)
}

var notInAName = regexp.MustCompile(`[^A-Za-z0-9]+`)

func number(name string, fallback, least int) (int, error) {
	value := os.Getenv(name)
	if value == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(value)
	if err != nil || n < least {
		return 0, wrongSetting{fmt.Sprintf("%s is %q and has to be a whole number, %d or more", name, value, least)}
	}
	return n, nil
}

func utcDay(name, fallback string) (time.Time, error) {
	value := os.Getenv(name)
	if value == "" {
		value = fallback
	}
	day, err := time.Parse(time.DateOnly, value)
	if err != nil {
		return day, wrongSetting{fmt.Sprintf("%s is %q and has to be a UTC day like %s", name, value, fallback)}
	}
	return day, nil
}

func readSettings() (settings, error) {
	set := settings{
		clickhouseURL: os.Getenv("CLICKHOUSE_URL"), user: os.Getenv("CLICKHOUSE_USER"), password: os.Getenv("CLICKHOUSE_PASSWORD"),
		lakeBucket: os.Getenv("LAKE_BUCKET"), tapeBucket: os.Getenv("TAPE_BUCKET"), marketBucket: os.Getenv("MARKET_BUCKET"), documentsBucket: os.Getenv("DOCUMENTS_BUCKET"), region: os.Getenv("REGION"), s3: os.Getenv("LAKE_S3"),
	}
	if set.clickhouseURL == "" {
		set.clickhouseURL = "http://127.0.0.1:8123"
	}
	if set.sealed = os.Getenv("LAKE_SEALED"); set.sealed == "" {
		// Where the server has it: terraform/live/lake/README.md.
		set.sealed = "/etc/ktrader/sealed.tsv"
	}
	if set.lock = os.Getenv("LAKE_LOCK"); set.lock == "" {
		// One for each ClickHouse. The server names its own, because its units have a /tmp of their own.
		set.lock = filepath.Join(os.TempDir(), "ktrader-lake-"+strings.Trim(notInAName.ReplaceAllString(set.clickhouseURL, "-"), "-")+".lock")
	}
	var missing []string
	for name, value := range map[string]string{
		"CLICKHOUSE_USER": set.user, "CLICKHOUSE_PASSWORD": set.password,
		"LAKE_BUCKET": set.lakeBucket, "TAPE_BUCKET": set.tapeBucket, "MARKET_BUCKET": set.marketBucket, "REGION": set.region,
	} {
		if value == "" {
			missing = append(missing, name)
		}
	}
	if len(missing) > 0 {
		return set, wrongSetting{"not set: " + strings.Join(missing, ", ") + ". On the server /usr/local/bin/lake sets them: run `sudo lake`"}
	}
	nodes := os.Getenv("LAKE_NODES")
	if nodes == "" {
		nodes = "a,b"
	}
	for _, node := range strings.Split(nodes, ",") {
		if strings.Trim(node, "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != "" || node == "" {
			return set, wrongSetting{fmt.Sprintf("LAKE_NODES is %q and has to be the recorders' names, separated by commas", nodes)}
		}
		set.nodes = append(set.nodes, node)
	}
	var err error
	// The tape's first day.
	if set.since, err = utcDay("LAKE_SINCE", "2026-12-30"); err != nil {
		return set, err
	}
	// Kalshi opened in July 2021.
	if set.pastSince, err = utcDay("LAKE_PAST_SINCE", "2021-06-30"); err != nil {
		return set, err
	}
	if set.botsSince, err = utcDay("LAKE_BOTS_SINCE", "2026-12-28"); err != nil {
		return set, err
	}
	if set.workers, err = number("LAKE_WORKERS", 4, 1); err != nil {
		return set, err
	}
	if set.fastDays, err = number("LAKE_FAST_DAYS", 92, 0); err != nil {
		return set, err
	}
	if set.fastBookDays, err = number("LAKE_FAST_BOOK_DAYS", 0, 0); err != nil {
		return set, err
	}
	return set, nil
}

// newLoader gives a loader without a list of what is kept shut: `command` reads it, and a test
// sets its own. A loader without one loads nothing (`loader.start`).
func newLoader(set settings, instance string) *loader {
	return &loader{
		set: set, now: time.Now, sources: sources(set),
		db: &clickhouse{address: set.clickhouseURL, user: set.user, password: set.password, name: writes + instance},
	}
}

func command(ctx context.Context, args []string, out io.Writer) error {
	if len(args) == 0 {
		return wrongUse
	}
	if args[0] == "health" && len(args) == 1 {
		// It also says which setting is missing, so it reads them itself.
		return health(ctx, out)
	}
	set, err := readSettings()
	if err != nil {
		return err
	}
	l := newLoader(set, fmt.Sprintf("%d-%d", os.Getpid(), time.Now().UnixNano()))
	// Every command that sorts rows or counts them needs the list, and none runs without it: no
	// list is never "nothing is kept shut". `health` reads no row and says what the loader said.
	if l.seal, err = readSeal(set.sealed); err != nil {
		problem := wrongSetting{err.Error() + ". Name the file in LAKE_SEALED, or put it there: it is notes/platform/all-data/sealed.tsv of macanderson/ktrader-data, and nothing is loaded without it"}
		if args[0] == "load" && len(args) == 1 {
			l.tell(ctx, problem.said)
		}
		return problem
	}
	l.sealFile = set.sealed
	if len(args) == 1 && (args[0] == "load" || args[0] == "rebuild") {
		release, err := onlyOne(set.lock)
		if err != nil {
			return err
		}
		defer release()
	}
	switch {
	case args[0] == "load" && len(args) == 1:
		return l.run(ctx)
	case args[0] == "rebuild" && len(args) == 1:
		return l.rebuild(ctx)
	case (args[0] == "check" || args[0] == "holes") && len(args) == 2:
		day, err := time.Parse(time.DateOnly, args[1])
		if err != nil {
			return wrongUse
		}
		l.db.name = reads + strconv.Itoa(os.Getpid())
		if args[0] == "holes" {
			return l.holes(ctx, day, out)
		}
		return l.check(ctx, day, out)
	}
	return wrongUse
}

var wrongUse = errors.New("lake load | rebuild | check <UTC day, like 2026-12-31> | holes <UTC day> | health")

// The check found a difference. It has said which.
var differs = errors.New("raw lines and rows differ")

// `health` has printed what is wrong.
var unwell = errors.New("not well")

func main() {
	log.SetFlags(0)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	code, said := exit(ctx, command(ctx, os.Args[1:], os.Stdout))
	if said != "" {
		fmt.Fprintln(os.Stderr, said)
	}
	os.Exit(code)
}

// exit gives the number that the program ends with, and what it says last.
// 0 well, or stopped as asked. 1 the check differs, messages are lost, health is not well, or the command failed.
// 2 a wrong command. 75 another loader or rebuild runs. 78 a wrong setting: systemd does not start the program again then.
func exit(ctx context.Context, err error) (code int, said string) {
	var setting wrongSetting
	var other busy
	switch {
	case err == nil, errors.Is(err, context.Canceled) && ctx.Err() != nil:
		return 0, ""
	case errors.Is(err, wrongUse):
		return 2, err.Error()
	case errors.As(err, &setting):
		return 78, "lake: a wrong setting: " + setting.said
	case errors.As(err, &other):
		return 75, "lake: " + other.said
	case errors.Is(err, differs), errors.Is(err, lost), errors.Is(err, unwell):
		return 1, ""
	}
	return 1, "lake: " + err.Error()
}
