// past: every trade and the one-minute candles that Kalshi's public API still gives, into the
// raw form `rest/v1/`. `past run` goes on for weeks, `past check <date>` compares a day with
// Kalshi's own volume, `past markets <date>` stores the list of a day's markets from its input,
// `past status` says how far the walk is, and `past ended` whether it has reached PAST_TO.
// ../../README.md has the rest.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"

	"github.com/macanderson/ktrader/apps/lake/past"
)

// badSettings is sysexits' EX_CONFIG. systemd does not start the process again after it.
const badSettings = 78

type settings struct {
	bucket, folder, region, dir, name, url string
	from, to                               time.Time
	tokens, candleDays                     int
	onlyCandles                            bool
	leaveOut                               []string
}

func readSettings(env func(string) string) (settings, error) {
	var problems []error
	text := func(name, usual string) string {
		if value := strings.TrimSpace(env(name)); value != "" {
			return value
		}
		return usual
	}
	number := func(name string, usual, least, most int) int {
		n, err := strconv.Atoi(text(name, strconv.Itoa(usual)))
		if err != nil || n < least || n > most {
			problems = append(problems, fmt.Errorf("%s must be a number from %d to %d", name, least, most))
		}
		return n
	}
	date := func(name string) time.Time {
		value := text(name, "")
		if value == "" {
			return time.Time{}
		}
		at, err := time.Parse(time.DateOnly, value)
		if err != nil {
			problems = append(problems, fmt.Errorf("%s must be a UTC day like 2026-11-01", name))
		}
		return at
	}
	s := settings{
		bucket: text("PAST_BUCKET", ""), folder: text("PAST_FOLDER", ""), region: text("AWS_REGION", ""),
		dir: text("PAST_DIR", ""), name: text("PAST_NAME", "all"), url: text("KALSHI_API_URL", past.KalshiURL),
		from: date("PAST_FROM"), to: date("PAST_TO"),
		// Kalshi gives an address 200 tokens a second. The bot and the recorders have addresses
		// of their own, and the lists of markets on this machine need some too.
		tokens: number("PAST_TOKENS", 100, 1, 2000), candleDays: number("PAST_CANDLE_DAYS", 730, 0, 36500),
	}
	switch text("PAST_ONLY_CANDLES", "no") {
	case "no":
	case "yes":
		s.onlyCandles = true
		if s.from.IsZero() || s.to.IsZero() || s.candleDays == 0 {
			problems = append(problems, errors.New("PAST_ONLY_CANDLES needs PAST_FROM, PAST_TO and PAST_CANDLE_DAYS above 0"))
		}
	default:
		problems = append(problems, errors.New("PAST_ONLY_CANDLES must be yes or no"))
	}
	for _, prefix := range strings.Split(text("PAST_CANDLE_LEAVE_OUT", ""), ",") {
		if prefix = strings.TrimSpace(prefix); prefix != "" {
			s.leaveOut = append(s.leaveOut, prefix)
		}
	}
	if (s.bucket == "") == (s.folder == "") {
		problems = append(problems, errors.New("set PAST_BUCKET, or PAST_FOLDER for a trial on the disk, and not both"))
	}
	if s.bucket != "" && s.region == "" {
		problems = append(problems, errors.New("AWS_REGION is missing"))
	}
	if s.dir == "" {
		problems = append(problems, errors.New("PAST_DIR is missing"))
	}
	if strings.ContainsAny(s.name, "/ ") {
		problems = append(problems, errors.New("PAST_NAME must not hold a slash or a space"))
	}
	if !s.to.IsZero() && !s.from.Before(s.to) {
		problems = append(problems, errors.New("PAST_TO must be later than PAST_FROM, which must be set with it"))
	}
	return s, errors.Join(problems...)
}

// touchEachMinute renews a file's time, at most once a minute. A walk stores nothing until its hour
// or day is whole, and the file shows in the meantime that Kalshi answers it
// (terraform/live/past/heartbeat.sh reads it).
func touchEachMinute(path string) func() {
	var last time.Time
	return func() {
		if now := time.Now(); now.Sub(last) >= time.Minute {
			last = now
			if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
				log.Print(err)
			} else if err := os.WriteFile(path, nil, 0o600); err != nil {
				log.Print(err)
			} else if err := os.Chtimes(path, now, now); err != nil {
				log.Print(err)
			}
		}
	}
}

func main() {
	log.SetFlags(log.LUTC | log.Ldate | log.Ltime)
	command := ""
	if len(os.Args) > 1 {
		command = os.Args[1]
	}
	if command != "run" && command != "status" && command != "ended" && !((command == "check" || command == "markets") && len(os.Args) == 3) {
		fmt.Fprintln(os.Stderr, "usage: past run | past check <UTC day> | past markets <UTC day> < tickers, one a line | past status | past ended")
		os.Exit(2)
	}
	s, err := readSettings(os.Getenv)
	if err != nil {
		log.Printf("wrong settings:\n%v", err)
		os.Exit(badSettings)
	}
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()

	var store past.Store = past.Folder(s.folder)
	if s.bucket != "" {
		cfg, err := config.LoadDefaultConfig(ctx, config.WithRegion(s.region))
		if err != nil {
			log.Fatalf("aws: %v", err)
		}
		store = past.Bucket{Client: s3.NewFromConfig(cfg), Name: s.bucket}
	}
	walk := &past.Walk{
		Kalshi: &past.Kalshi{
			Base: s.url, HTTP: &http.Client{Timeout: 2 * time.Minute}, Tokens: float64(s.tokens),
			Now: time.Now, Sleep: past.SleepFor, Log: log.Printf,
		},
		Store: store, Dir: s.dir, Name: s.name, From: s.from, To: s.to, CandleDays: s.candleDays, OnlyCandles: s.onlyCandles, LeaveOut: s.leaveOut,
		BatchReach: 40 * 24 * time.Hour, Behind: time.Hour, PageSize: 1000,
		Now: time.Now, Sleep: past.SleepFor, Log: log.Printf,
	}
	switch command {
	case "run":
		walk.Kalshi.Answered = touchEachMinute(filepath.Join(s.dir, "answered"))
		err := walk.Run(ctx)
		if err != nil && ctx.Err() == nil {
			// systemd starts it again, and it goes on with the hour that failed.
			log.Fatalf("stopped: %v", err)
		}
		log.Print("ended")
	case "ended":
		st, err := walk.LoadState(ctx)
		if err != nil && !errors.Is(err, past.ErrNoFile) {
			log.Fatal(err)
		}
		if err != nil || !walk.Ended(st) {
			os.Exit(1)
		}
	case "status":
		st, err := walk.LoadState(ctx)
		if errors.Is(err, past.ErrNoFile) {
			log.Fatalf("the walk %q has not finished an hour yet", s.name)
		}
		if err != nil {
			log.Fatal(err)
		}
		json.NewEncoder(os.Stdout).Encode(st)
	case "markets":
		day, err := time.Parse(time.DateOnly, os.Args[2])
		if err != nil {
			log.Fatalf("%q is not a UTC day like 2026-11-01", os.Args[2])
		}
		n, err := past.PutMarkets(ctx, store, s.dir, day, os.Stdin)
		if err != nil {
			log.Fatal(err)
		}
		log.Printf("%s names %d markets", past.MarketsKey(day), n)
	case "check":
		from, err := time.Parse(time.DateOnly, os.Args[2])
		if err != nil {
			log.Fatalf("%q is not a UTC day like 2026-11-01", os.Args[2])
		}
		result, err := past.Check(ctx, store, from)
		if err != nil {
			log.Fatal(err)
		}
		result.Print(os.Stdout)
		if !result.OK() {
			os.Exit(1)
		}
	}
}
