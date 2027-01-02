// reference records what Kalshi tells only over REST: every series, event, market and
// milestone with all fields, and the live data of games in play. It needs no key, places no
// order and holds no market logic. README.md has the format, the settings and the limits.
//
// Map: kalshi.go one request, and the rate limit. lists.go what is asked, and what a line
// holds. pass.go a list whole, or only what changed. named.go markets by name (`cover`).
// live.go games in play. state.go what has been asked. segment.go files on disk. store.go
// the bucket. health.go the two pages on the local port. main.go joins them.
// `../sql/ref_*.sql` turns the lines into the tables `ref_*`.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"math/rand/v2"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/service/s3"
)

// badSettings is sysexits' EX_CONFIG. systemd does not start the process again after it.
const badSettings = 78

type settings struct {
	bucket, region, dir  string
	spacing, round, live time.Duration
	whole                time.Duration
	port                 int
}

func readSettings(env func(string) string) (settings, error) {
	var problems []error
	need := func(name string) string {
		value := strings.TrimSpace(env(name))
		if value == "" {
			problems = append(problems, fmt.Errorf("%s is missing", name))
		}
		return value
	}
	number := func(name string, usual, least, most int) int {
		text := strings.TrimSpace(env(name))
		if text == "" {
			return usual
		}
		n, err := strconv.Atoi(text)
		if err != nil || n < least || n > most {
			problems = append(problems, fmt.Errorf("%s must be a number from %d to %d", name, least, most))
		}
		return n
	}
	s := settings{
		bucket: need("REFERENCE_BUCKET"), region: need("AWS_REGION"), dir: need("REFERENCE_DIR"),
		spacing: time.Duration(number("REFERENCE_SPACING_MS", 700, 50, 60_000)) * time.Millisecond,
		round:   time.Duration(number("REFERENCE_ROUND_SECONDS", 60, 10, 3600)) * time.Second,
		live:    time.Duration(number("REFERENCE_LIVE_SECONDS", 10, 0, 3600)) * time.Second,
		whole:   time.Duration(number("REFERENCE_WHOLE_DAYS", 7, 0, 365)) * 24 * time.Hour,
		port:    port(env, &problems),
	}
	return s, errors.Join(problems...)
}

func port(env func(string) string, problems *[]error) int {
	text := strings.TrimSpace(env("REFERENCE_HEALTH_PORT"))
	if text == "" {
		return 8789
	}
	n, err := strconv.Atoi(text)
	if err != nil || n < 1 || n > 65535 {
		*problems = append(*problems, errors.New("REFERENCE_HEALTH_PORT must be a number from 1 to 65535"))
	}
	return n
}

func main() {
	log.SetFlags(0)
	if len(os.Args) > 1 && os.Args[1] == "cover" {
		var problems []error
		os.Exit(askToCover(fmt.Sprintf("http://127.0.0.1:%d", port(os.Getenv, &problems)), os.Stdin, os.Stdout))
	}
	set, err := readSettings(os.Getenv)
	if err != nil {
		log.Print(err)
		os.Exit(badSettings)
	}
	if err := record(set); err != nil {
		log.Fatal(err)
	}
}

// askToCover hands the tickers on `in` to the recorder that runs on this machine, so that
// they share its rate limit and its files. It prints the tickers that Kalshi does not know
// and gives the exit code: 0 when every ticker has a line now, 1 when not.
func askToCover(address string, in io.Reader, out io.Writer) int {
	res, err := http.Post(address+"/cover", "text/plain", in)
	if err != nil {
		log.Printf("the recorder did not answer: %v. Is it running?", err)
		return 1
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil || res.StatusCode != http.StatusOK {
		log.Printf("the recorder could not ask Kalshi (%d): %s %v", res.StatusCode, strings.TrimSpace(string(body)), err)
		return 1
	}
	missing := strings.Fields(string(body))
	for _, ticker := range missing {
		fmt.Fprintln(out, ticker)
	}
	if len(missing) > 0 {
		log.Printf("Kalshi knows %d of these tickers neither live nor in its archive. They stand above.", len(missing))
		return 1
	}
	return 0
}

func record(set settings) error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, os.Interrupt)
	defer stop()
	aws, err := config.LoadDefaultConfig(ctx, config.WithRegion(set.region))
	if err != nil {
		return err
	}
	old, err := recoverSegments(set.dir)
	if err != nil {
		return err
	}
	bucket := &store{client: s3.NewFromConfig(aws), bucket: set.bucket, dir: set.dir, prefix: bucketPrefix, queue: make(chan string, 1<<16)}
	// The last files are sent after ctx has ended.
	sending, giveUp := context.WithCancel(context.Background())
	defer giveUp()
	var senders sync.WaitGroup
	for range 4 {
		senders.Go(func() { bucket.run(sending) })
	}
	for _, path := range old {
		bucket.add(path)
	}

	r, err := newRecorder(set, &http.Client{Timeout: 2 * time.Minute}, restURL, bucket.add)
	if err != nil {
		return err
	}
	games := &live{r: r, fast: set.live, slow: 5 * time.Minute, games: map[string]*game{}}
	r.seen = games.see
	r.kalshi.onWait = func(path string, status int, why string, wait time.Duration) {
		log.Printf("kalshi made %s wait %s: %d %s", path, wait.Round(time.Millisecond), status, why)
	}
	health := &report{r: r, bucket: bucket, behind: 30 * time.Minute, combosBehind: 6 * time.Hour}
	if set.live > 0 {
		health.games = games
	}
	server := &http.Server{Addr: fmt.Sprintf("127.0.0.1:%d", set.port), Handler: health.pages(ctx), ReadHeaderTimeout: 10 * time.Second}
	go func() {
		if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
			log.Printf("the health page cannot be served: %v", err)
			stop()
		}
	}()

	var running sync.WaitGroup
	loop := func(every time.Duration, what string, round func(context.Context) error) {
		running.Go(func() {
			for ctx.Err() == nil {
				if err := round(ctx); err != nil && ctx.Err() == nil {
					log.Printf("%s: %v", what, err)
				}
				if !sleep(ctx, every) {
					return
				}
			}
		})
	}
	loop(set.round, "changes", func(ctx context.Context) error {
		err := r.changeRound(ctx)
		if err == nil {
			health.caughtUp.Store(time.Now().UnixNano())
		}
		return err
	})
	loop(set.round, "changes of combos", func(ctx context.Context) error {
		err := r.comboRound(ctx)
		if err == nil {
			health.combosCaughtUp.Store(time.Now().UnixNano())
		}
		return err
	})
	loop(time.Minute, "whole lists", r.wholeRound)
	if set.live > 0 {
		loop(time.Minute, "games in play", games.fillRound)
		loop(time.Second, "live data", games.round)
	}
	loop(10*time.Second, "files", func(context.Context) error { return r.out.rotate(time.Now().UnixNano(), false) })

	running.Wait()
	_ = server.Close()
	err = r.out.rotate(0, true)
	close(bucket.queue)
	// systemd kills after 90 seconds. What is left over, the next start sends.
	late := time.AfterFunc(60*time.Second, giveUp)
	senders.Wait()
	late.Stop()
	return err
}

func newRecorder(set settings, client *http.Client, address string, closed func(string)) (*recorder, error) {
	st, err := readState(set.dir)
	if err != nil {
		return nil, fmt.Errorf("%s cannot be read: %w. Delete it to ask for everything again", stateFile, err)
	}
	if err := st.begin(time.Now().Unix()); err != nil {
		return nil, err
	}
	kalshi := &rest{client: client, url: address, now: time.Now, sleep: sleep, part: rand.Float64,
		pace: &pacer{every: set.spacing, now: time.Now, sleep: sleep}}
	return &recorder{kalshi: kalshi, out: &files{dir: set.dir, closed: closed}, state: st, now: time.Now, wholeEvery: set.whole}, nil
}
