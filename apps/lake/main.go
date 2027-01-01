// lake: the loader. It turns the recorders' raw files into Parquet in the lake's bucket and
// into the tables of ClickHouse, and says how far it is.
//
//	lake load           goes on for ever: the newest files first, then the backlog
//	lake rebuild        makes the tables anew from the Parquet in the bucket
//	lake check <date>   a UTC day: raw lines against rows, ends with 1 when they differ
//	lake health         one JSON object, ends with 0 when all is well
//
// Files: main.go the commands and settings. sources.go where raw files lie and which tables a
// stream feeds. plan.go which node's files are loaded. seal.go which rows are kept shut.
// tables.go the databases, tables and views. load.go a file's way into the lake, step by step,
// and what a start finds of a loader that was killed. pass.go what one round lists and does.
// rebuild.go, check.go, health.go the other three commands. clickhouse.go the one way to
// ClickHouse. raw.go a file that a crash cut off.
//
// The loader holds no AWS key and reads no bucket itself: ClickHouse does, with the machine's
// role. `terraform/live/lake/README.md` says what the machine hands to this program.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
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
	lakeBucket, tapeBucket        string
	region                        string
	// Another S3 than Amazon's: `<address>/<bucket>/<key>`. The tests have one.
	s3 string
	// The recorders of the tape, as `TAPE_NODE` names them on their machines.
	nodes []string
	// The first UTC day of the tape.
	since time.Time
	// Files that are converted at the same time.
	workers int
	// How many days the fast tables hold: the newest 3 to 6 months (the owner's decision 8 of
	// 31 December 2026), and fewer days of the whole order book, which is far larger. Older
	// rows are read from Parquet through the same view. The numbers are the loader's until
	// one day has been measured on the server.
	fastDays, fastBookDays int
}

// url gives an object's address in the form that ClickHouse's settings tie the role to
// (`terraform/live/lake/server/clickhouse.xml`).
func (s settings) url(bucket, key string) string {
	if s.s3 != "" {
		return strings.TrimSuffix(s.s3, "/") + "/" + bucket + "/" + key
	}
	return fmt.Sprintf("https://%s.s3.%s.amazonaws.com/%s", bucket, s.region, key)
}

func number(name string, fallback int) (int, error) {
	value := os.Getenv(name)
	if value == "" {
		return fallback, nil
	}
	n, err := strconv.Atoi(value)
	if err != nil || n < 1 {
		return 0, wrongSetting{fmt.Sprintf("%s is %q and has to be a whole number above 0", name, value)}
	}
	return n, nil
}

func readSettings() (settings, error) {
	set := settings{
		clickhouseURL: os.Getenv("CLICKHOUSE_URL"), user: os.Getenv("CLICKHOUSE_USER"), password: os.Getenv("CLICKHOUSE_PASSWORD"),
		lakeBucket: os.Getenv("LAKE_BUCKET"), tapeBucket: os.Getenv("TAPE_BUCKET"), region: os.Getenv("REGION"), s3: os.Getenv("LAKE_S3"),
	}
	if set.clickhouseURL == "" {
		set.clickhouseURL = "http://127.0.0.1:8123"
	}
	var missing []string
	for name, value := range map[string]string{
		"CLICKHOUSE_USER": set.user, "CLICKHOUSE_PASSWORD": set.password,
		"LAKE_BUCKET": set.lakeBucket, "TAPE_BUCKET": set.tapeBucket, "REGION": set.region,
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
	since := os.Getenv("LAKE_SINCE")
	if since == "" {
		// The tape's first day.
		since = "2026-12-30"
	}
	var err error
	if set.since, err = time.Parse(time.DateOnly, since); err != nil {
		return set, wrongSetting{fmt.Sprintf("LAKE_SINCE is %q and has to be a UTC day like 2026-12-30", since)}
	}
	if set.workers, err = number("LAKE_WORKERS", 4); err != nil {
		return set, err
	}
	if set.fastDays, err = number("LAKE_FAST_DAYS", 92); err != nil {
		return set, err
	}
	if set.fastBookDays, err = number("LAKE_FAST_BOOK_DAYS", 14); err != nil {
		return set, err
	}
	return set, nil
}

func newLoader(set settings, instance string) *loader {
	return &loader{
		set: set, now: time.Now, sources: sources(set), seal: sealLines,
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
	switch {
	case args[0] == "load" && len(args) == 1:
		return l.run(ctx)
	case args[0] == "rebuild" && len(args) == 1:
		return l.rebuild(ctx)
	case args[0] == "check" && len(args) == 2:
		day, err := time.Parse(time.DateOnly, args[1])
		if err != nil {
			return wrongUse
		}
		l.db.name = reads + strconv.Itoa(os.Getpid())
		return l.check(ctx, day, out)
	}
	return wrongUse
}

var wrongUse = errors.New("lake load | rebuild | check <UTC day, like 2026-12-31> | health")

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
// 0 well, or stopped as asked. 1 the check differs, health is not well, or the command failed.
// 2 a wrong command. 78 a wrong setting: systemd does not start the program again then.
func exit(ctx context.Context, err error) (code int, said string) {
	var setting wrongSetting
	switch {
	case err == nil, errors.Is(err, context.Canceled) && ctx.Err() != nil:
		return 0, ""
	case errors.Is(err, wrongUse):
		return 2, err.Error()
	case errors.As(err, &setting):
		return 78, "lake: a wrong setting: " + setting.said
	case errors.Is(err, differs), errors.Is(err, unwell):
		return 1, ""
	}
	return 1, "lake: " + err.Error()
}
