// Command match lists both venues, finds the twins and writes the list. `../../README.md` says how to run it.
//
//	match run   -dir <folder>    read the lists, match, write match.jsonl, a tape file, the sample
//	match check -dir <folder>    count the second agent's answers to the sample
//	match watch -dir <folder>    the service: keep match.jsonl fresh without an end (watch.go)
//	match health -dir <folder>   is the service well? Exit 1 when it is not
//
// It prints counts and no market data. It needs no key: the model's key is only for the candidates.
package main

import (
	"context"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"syscall"
	"time"

	"github.com/macanderson/ktrader/apps/tape/match"
	"github.com/macanderson/ktrader/apps/tape/match/model"
)

const sealedHelp = "the file with the Kalshi series that are kept shut. MATCH_SEALED names it too. Nothing runs without one"

func main() {
	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "Say what to do: match run, check, watch or health, each with -dir <folder>.")
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var err error
	switch os.Args[1] {
	case "run":
		err = run(ctx, os.Args[2:])
	case "check":
		err = check(os.Args[2:])
	case "watch":
		err = watch(ctx, os.Args[2:])
	case "health":
		err = health(os.Args[2:])
	default:
		err = fmt.Errorf("%q is not known. Use run, check, watch or health", os.Args[1])
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("run", flag.ExitOnError)
	dir := flags.String("dir", "", "folder for the list, the stored answers and the sample")
	polyFile := flags.String("poly-events", "", "read Polymarket's events from this file, one on each line, not from the API")
	kalshiFile := flags.String("kalshi-events", "", "read Kalshi's events from this file, one on each line, not from the API")
	leaveOut := flags.String("leave-out", "", "more Kalshi series, separated by commas, whose volume is not counted. Those of -sealed never are")
	sealedFile := flags.String("sealed", os.Getenv("MATCH_SEALED"), sealedHelp)
	sample := flags.Int("sample", match.SampleSize, "how many pairs to draw for the second agent. 0 draws none")
	seed := flags.Uint64("seed", 1, "the seed of the draw")
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *dir == "" {
		return fmt.Errorf("Name the folder: -dir <folder>.")
	}
	// Before anything is read or written: without the list nothing may leave.
	sealed, err := match.ReadSealed(*sealedFile)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(*dir, "tape"), 0o700); err != nil {
		return err
	}

	list := filepath.Join(*dir, "match.jsonl")
	before := lastList(list)

	began := time.Now()
	var source match.Source
	polys, err := listOr(*polyFile, match.ReadPolyFile, func() ([]match.Poly, error) { return source.ListPoly(ctx) })
	if err != nil {
		return err
	}
	kalshis, err := listOr(*kalshiFile, match.ReadKalshiFile, func() ([]match.Kalshi, error) { return source.ListKalshi(ctx) })
	if err != nil {
		return err
	}

	answers, err := openAnswers(*dir)
	if err != nil {
		return err
	}
	input := match.Input{Polys: polys, Kalshis: kalshis, Sealed: sealed, Answers: answers, Before: before}
	if input.Judge, err = judgeOf(sealed); err != nil {
		return err
	}
	started := time.Now()
	// With an error the rows are still the whole list: every row of a rule and of every stored answer. Only the
	// asking ended early (match.Run), so the list is written, and the next run asks who is still waiting.
	result, runErr := match.Run(ctx, input)
	rows := append(slices.Clone(result.Rows), result.Refuted...)
	if err := match.WriteJSONL(list, rows); err != nil {
		return err
	}
	written := time.Now()
	tape, err := os.Create(filepath.Join(*dir, "tape", fmt.Sprintf("%d.tsv", started.UnixNano())))
	if err != nil {
		return err
	}
	if err := match.WriteTape(tape, started.UnixNano(), rows); err != nil {
		tape.Close()
		return err
	}
	if err := tape.Close(); err != nil {
		return err
	}
	if err := writeWaiting(*dir, result.Waiting, sealed); err != nil {
		return err
	}
	if *sample > 0 {
		drawn, err := match.Draw(result.Rows, *sample, *seed, polys, kalshis, sealed)
		if err != nil {
			return err
		}
		if err := match.WriteJSONL(filepath.Join(*dir, "sample.jsonl"), drawn); err != nil {
			return err
		}
	}

	fmt.Printf("read: %d markets of Polymarket, %d of Kalshi that can still trade, without combos\n", len(polys), len(kalshis))
	fmt.Printf("kept out by the never list: %d markets of Polymarket\n", result.Blocked)
	pairs := map[string]map[string]bool{}
	for _, row := range result.Rows {
		name := row.Family + " " + string(row.Kind)
		if pairs[name] == nil {
			pairs[name] = map[string]bool{}
		}
		pairs[name][row.ConditionID+"|"+row.KalshiTicker] = true
	}
	names := make([]string, 0, len(pairs))
	for name := range pairs {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		fmt.Printf("pairs, %s: %d\n", name, len(pairs[name]))
	}
	fmt.Printf("rows: %d, tokens to record: %d\n", len(result.Rows), len(match.AssetIDs(result.Rows)))
	fmt.Printf("pairs taken back, rows of kind no: %d\n", len(result.Refuted))
	fmt.Printf("time from the first question to the written list: %d s\n", int64(written.Sub(began).Seconds()))
	if len(before) > 0 {
		fresh, late, longest := match.Late(before, result.Rows, written.UnixMilli(), match.OpenWithin.Milliseconds())
		fmt.Printf("new tokens: %d, of them %d written more than %d s after both markets were open, the longest after %d s\n", fresh, late, int64(match.OpenWithin.Seconds()), longest/1000)
	}
	fmt.Printf("candidates: %d asked now, %d wait for a judge (waiting.jsonl), of them %d that the judge could not answer\n", result.Asked, len(result.Waiting), result.Failed)
	if result.Undecided > 0 {
		fmt.Printf("tokens without a row because the judge gave them several twins: %d\n", result.Undecided)
	}

	// VolumeShare leaves out every series that is kept shut by itself. The flag names more.
	leftOut := map[string]bool{}
	for _, series := range strings.Split(*leaveOut, ",") {
		if series = strings.TrimSpace(series); series != "" {
			leftOut[series] = true
		}
	}
	for _, span := range []struct {
		name   string
		volume func(match.Kalshi) string
	}{
		{"the last 24 hours", func(k match.Kalshi) string { return k.Volume24h }},
		{"the whole life of the open markets", func(k match.Kalshi) string { return k.Volume }},
	} {
		share := match.VolumeShare(kalshis, result.Rows, span.volume, sealed, leftOut)
		fmt.Printf("volume with a twin, %s: %s. Combos and %d series are left out\n", span.name, share, share.LeftOut)
	}
	return runErr
}

// lastList is the list that stands in match.jsonl, or nil.
func lastList(path string) []match.Row {
	before, err := match.ReadJSONL[match.Row](path)
	if err != nil && !os.IsNotExist(err) {
		// The recorder needs the new list more than the `no` rows. They are lost, so it is said.
		fmt.Printf("the last match.jsonl cannot be read, so no pair of it can be taken back: %v\n", err)
		return nil
	}
	return before
}

func openAnswers(dir string) (*match.Answers, error) {
	answers, err := match.OpenAnswers(filepath.Join(dir, "answers.jsonl"))
	if err == nil && answers.Unread > 0 {
		fmt.Printf("answers.jsonl: %d lines were no answer. Their pairs are asked again\n", answers.Unread)
	}
	return answers, err
}

// judgeOf is the model when MATCH_MODEL_KEY is set, and nil without it.
func judgeOf(sealed *match.SealedList) (match.Judge, error) {
	key := os.Getenv("MATCH_MODEL_KEY")
	if key == "" {
		return nil, nil
	}
	return model.New(model.Settings{Key: key, Sealed: sealed, Endpoint: os.Getenv("MATCH_MODEL_ENDPOINT"), Model: os.Getenv("MATCH_MODEL"), Effort: os.Getenv("MATCH_MODEL_EFFORT")})
}

func writeWaiting(dir string, pairs []match.Pair, sealed *match.SealedList) error {
	waiting := make([]match.Drawn, 0, len(pairs))
	for _, pair := range pairs {
		waiting = append(waiting, match.Describe([]match.Row{{ConditionID: pair.Poly.ConditionID, KalshiTicker: pair.Kalshi.Ticker, Family: "model"}}, []match.Poly{pair.Poly}, []match.Kalshi{pair.Kalshi}, sealed)...)
	}
	return match.WriteJSONL(filepath.Join(dir, "waiting.jsonl"), waiting)
}

func listOr[T any](path string, read func(string) ([]T, error), list func() ([]T, error)) ([]T, error) {
	if path != "" {
		return read(path)
	}
	return list()
}

func check(args []string) error {
	flags := flag.NewFlagSet("check", flag.ExitOnError)
	dir := flags.String("dir", "", "folder with sample.jsonl, match.jsonl and the second agent's checked.jsonl")
	sealedFile := flags.String("sealed", os.Getenv("MATCH_SEALED"), sealedHelp)
	if err := flags.Parse(args); err != nil {
		return err
	}
	if *dir == "" {
		return fmt.Errorf("Name the folder: -dir <folder>.")
	}
	sealed, err := match.ReadSealed(*sealedFile)
	if err != nil {
		return err
	}
	drawn, err := match.ReadJSONL[match.Drawn](filepath.Join(*dir, "sample.jsonl"))
	if err != nil {
		return err
	}
	all, err := match.ReadJSONL[match.Row](filepath.Join(*dir, "match.jsonl"))
	if err != nil {
		return err
	}
	// The rows of kind `no` are no twins: nothing was drawn from them and nothing is to prove.
	all = match.Twins(all)
	sample, list, err := match.Tied(drawn, all, sealed)
	if err != nil {
		return err
	}
	checks, err := match.ReadJSONL[match.Checked](filepath.Join(*dir, "checked.jsonl"))
	if err != nil {
		return fmt.Errorf("%w. The second agent writes one line for each pair of sample.jsonl: list, condition_id, kalshi_ticker, holds, blocked, note, by", err)
	}
	// A family counts as there when it has a pair that can be drawn: Sample draws none of a market that is kept shut.
	have := map[string]bool{}
	for _, row := range all {
		if !sealed.Has(row.KalshiTicker) {
			have[row.Family] = true
		}
	}
	var families []string
	for family := range have {
		families = append(families, family)
	}
	tally := match.Score(sample, list, checks)
	fmt.Printf("pairs %d, unchecked %d, unsigned %d, blocked %d, same %d of %d hold, near %d of %d hold\n", tally.Pairs, tally.Unchecked, tally.Unsigned, tally.Blocked, tally.SameHold, tally.Same, tally.NearHold, tally.Near)
	names := make([]string, 0, len(tally.Signed))
	for name := range tally.Signed {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		fmt.Printf("signed by %q: %d. It may not be who wrote the rules\n", name, tally.Signed[name])
	}
	if problems := tally.Problems(match.SampleSize, families); len(problems) > 0 {
		return fmt.Errorf("%s", strings.Join(problems, "\n"))
	}
	fmt.Println("the proof holds")
	return nil
}
