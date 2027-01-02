// `lake load`: what one round lists, and what it does with the files it finds.
//
// A round lists folders of raw files, newest first, and for each stream and hour asks plan.go
// which files to count, to load and to take out. Listing is the one thing that costs money for
// nothing, so a round lists little:
//
//	every round        the hour that is being written and the one before, first and to their end
//	every 15 minutes   today and yesterday whole: a file can come late, and an hour's node is
//	                   picked anew while its files are young (`settledAfter`)
//	the backlog        when those two are done, one earlier day a round, back to the recorders' first day and then the days
//	                   that a source of the past has files of (`pastDays`), and each of
//	                   them again a day later. A day with a file that failed comes again
//	                   after 15 minutes, and the days before it are not kept waiting
//	                   A whole day gets `dayFor` a round and goes on in the next one: the newest
//	                   hour, the match list and the list of what is kept shut do not wait for it
//	once a start       every file of the stream that says what Polymarket's other streams mean
//	                   (`source.first`): twins.go
package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"log"
	"maps"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	idle = 15 * time.Second
	// Both whole days are listed again this often.
	warmEvery = 15 * time.Minute
	// A day of the backlog is listed again this often.
	backlogEvery = 24 * time.Hour
	// The days that a source of the past has files of are asked for this often.
	pastEvery = time.Hour
	// From this age on an hour that is loaded whole from one node stays as it is.
	settledAfter = 48 * time.Hour
	// So long after five minutes have ended a recorder's file of them may still come.
	onItsWay = 5 * time.Minute
	// A day of the backlog with a file that failed is listed again this often.
	retryEvery = 15 * time.Minute
	// So long a round works on a whole day before it looks at the newest hours again.
	dayFor = 2 * time.Minute
	// A stream and hour that failed this many rounds in a row is a problem for `lake health`.
	patience = 3
)

// scope is a folder to list: a UTC day, or one hour of it.
type scope struct {
	day time.Time
	// -1: the whole day.
	hour int
	// After this moment no further stream and hour is begun, and the next round goes on. Zero: all of it.
	until time.Time
}

// list gives the raw files of a source in a scope, all nodes together.
func (l *loader) list(ctx context.Context, s *source, sc scope) ([]rawFile, error) {
	nodes := slices.Clone(s.nodes)
	if len(nodes) == 0 || s.bare {
		nodes = append(nodes, "")
	}
	var files []rawFile
	for _, node := range nodes {
		folder := s.prefix
		if node != "" {
			folder += "node=" + node + "/"
		}
		folder += "date=" + sc.day.Format(time.DateOnly) + "/"
		if sc.hour >= 0 {
			folder += fmt.Sprintf("hour=%02d/", sc.hour)
		}
		found, err := l.listFolder(ctx, s, folder, "**")
		if err != nil {
			return nil, err
		}
		files = append(files, found...)
	}
	return files, nil
}

// listFolder gives the raw files of a source below a folder whose names fit `glob`.
func (l *loader) listFolder(ctx context.Context, s *source, folder, glob string) (files []rawFile, err error) {
	var found []struct {
		Path string `json:"path"`
		Etag string `json:"etag"`
		Size int64  `json:"size"`
	}
	// The format `One` reads no file: ClickHouse lists the keys and that is all.
	if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT _path AS path, _etag AS etag, _size AS size FROM s3(%s, 'One')",
		text(l.set.url(s.bucket, folder+glob))), &found); err != nil {
		return nil, fmt.Errorf("the list of %s: %w", folder, err)
	}
	for _, one := range found {
		// `_path` is the key, with the bucket before it.
		at := strings.Index(one.Path, folder)
		if at < 0 {
			return nil, fmt.Errorf("the list of %s names %q, which does not lie there", folder, one.Path)
		}
		f, ok := s.parse(one.Path[at:])
		if !ok {
			continue
		}
		f.etag, f.size = strings.Trim(one.Etag, `"`), one.Size
		files = append(files, f)
	}
	return files, nil
}

func newState() unitState {
	return unitState{done: map[string]bool{}, held: map[string]bool{}, breaks: map[string]uint64{}, filled: map[string]string{}, again: map[string]bool{}}
}

// stateOf adds to `state` what the lake knows of a source's files of one day: which are loaded, and
// whose notes are counted.
func (l *loader) stateOf(ctx context.Context, s *source, day string, files []rawFile, state unitState) error {
	byKey := map[string]rawFile{}
	for _, f := range files {
		byKey[f.key] = f
	}
	partition := text(day) + " AND " + s.rows()
	var loaded []struct {
		Key     string `json:"src_key"`
		Etag    string `json:"etag"`
		Version string `json:"version"`
	}
	if err := l.db.rows(ctx, "", "SELECT src_key, etag, version FROM lake.loaded_fast WHERE _partition_id = "+partition, &loaded); err != nil {
		return err
	}
	var said map[string]string
	if s.twins() {
		var err error
		if said, err = l.twinsOf(ctx, "_partition_id = "+partition); err != nil {
			return err
		}
	}
	for _, row := range loaded {
		state.held[row.Key] = true
		version, fill, isFiller := strings.Cut(row.Version, fillMark)
		if f, listed := byKey[row.Key]; listed && f.etag == row.Etag && l.version(f, said) == version {
			if isFiller {
				state.filled[row.Key] = fill
			} else {
				state.done[row.Key] = true
			}
		}
	}
	var seen []struct {
		Key    string `json:"src_key"`
		Etag   string `json:"etag"`
		Breaks uint64 `json:"breaks"`
		Rule   uint8  `json:"rule"`
	}
	if err := l.db.rows(ctx, "", "SELECT src_key, etag, breaks, rule FROM lake_load.seen WHERE _partition_id = "+partition, &seen); err != nil {
		return err
	}
	// The first file of each node in each stream and hour.
	firsts := map[string]uint64{}
	for _, f := range files {
		name := f.node + " " + f.unit()
		if first, found := firsts[name]; !found || f.slot() < first {
			firsts[name] = f.slot()
		}
	}
	for _, row := range seen {
		f, listed := byKey[row.Key]
		switch {
		case !listed || f.etag != row.Etag:
		case row.Rule == breakRule:
			state.breaks[row.Key] = row.Breaks
			delete(state.again, row.Key)
		case row.Breaks == 0 && firsts[f.node+" "+f.unit()] == f.slot():
			if _, counted := state.breaks[row.Key]; !counted {
				state.again[row.Key] = true
			}
		default:
			if _, counted := state.breaks[row.Key]; !counted {
				state.breaks[row.Key] = row.Breaks
			}
		}
	}
	return nil
}

// pass lists one scope and does what plan.go asks for. `worked`: it changed something.
// `failures`: so many streams and hours could not be done, and the log says why. A source that
// cannot be listed is one of them, and the sources after it are loaded all the same.
func (l *loader) pass(ctx context.Context, sc scope) (worked bool, failures int, err error) {
	if err := l.recover(ctx); err != nil {
		return false, 0, err
	}
	l.cut = false
	for _, s := range l.inOrder() {
		if sc.day.Before(s.since) {
			continue
		}
		did, failed, err := l.source(ctx, s, sc)
		worked, failures = worked || did, failures+failed
		what := "the source " + s.name
		var no *refused
		switch {
		case err == nil:
			l.ended(what, nil)
		case killed(ctx, err) || !errors.As(err, &no):
			return worked, failures, err
		default:
			failures++
			l.ended(what, err)
		}
	}
	return worked, failures, nil
}

// inOrder gives the sources with the one first that has a match list: what it says shuts rows that lie in the
// lake already, and the tape of a whole day would keep it waiting.
func (l *loader) inOrder() []*source {
	return slices.SortedStableFunc(slices.Values(l.sources), func(a, b *source) int {
		switch {
		case a.first != "" && b.first == "":
			return -1
		case a.first == "" && b.first != "":
			return 1
		}
		return 0
	})
}

// ended notes for `report` how a stream and hour, or a whole source, came out of a round.
func (l *loader) ended(what string, err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if err == nil {
		delete(l.failing, what)
		delete(l.failed, what)
		return
	}
	l.failing[what]++
	l.failed[what] = err.Error()
	log.Printf("%s: %v", what, err)
}

// source does one source's part of a pass.
func (l *loader) source(ctx context.Context, s *source, sc scope) (worked bool, failures int, err error) {
	if s.first != "" && !l.ready[s.name] {
		// Every file of that stream, whatever its day: one of them can say of a market of today
		// that it is kept shut.
		files, err := l.listFolder(ctx, s, s.prefix, "date=*/hour=*/stream="+s.first+"/**")
		if err != nil {
			return false, 0, err
		}
		if worked, failures, err = l.files(ctx, s, files, time.Time{}); err != nil || failures > 0 {
			return worked, failures, err
		}
		l.ready[s.name] = true
	}
	files, err := l.list(ctx, s, sc)
	if err != nil {
		return worked, failures, err
	}
	if s.live {
		at := l.newest[s.name]
		for _, f := range files {
			at.raw = max(at.raw, f.ns)
		}
		l.newest[s.name] = at
	}
	if s.first != "" {
		var first, rest []rawFile
		for _, f := range files {
			if f.stream == s.first {
				first = append(first, f)
			} else {
				rest = append(rest, f)
			}
		}
		did, failed, err := l.files(ctx, s, first, time.Time{})
		worked, failures = worked || did, failures+failed
		if err != nil || failed > 0 {
			return worked, failures, err
		}
		files = rest
	}
	did, failed, err := l.files(ctx, s, files, sc.until)
	return worked || did, failures + failed, err
}

// files does what plan.go asks for with listed files of one source, several streams and hours at a time. After
// `until` it begins no further one once it has loaded something, and says so in `loader.cut`.
func (l *loader) files(ctx context.Context, s *source, files []rawFile, until time.Time) (worked bool, failures int, err error) {
	if len(files) == 0 {
		return false, 0, nil
	}
	state := newState()
	days := map[string]bool{}
	for _, f := range files {
		if !days[f.partition()] {
			days[f.partition()] = true
			if err := l.stateOf(ctx, s, f.partition(), files, state); err != nil {
				return false, 0, err
			}
		}
	}
	units := map[string][]rawFile{}
	for _, f := range files {
		units[f.unit()] = append(units[f.unit()], f)
		if state.done[f.key] {
			l.known(f)
		}
	}
	names := make([]string, 0, len(units))
	for unit := range units {
		names = append(names, unit)
	}
	// The newest hour first. Within an hour the order of the streams does not matter.
	sort.Sort(sort.Reverse(sort.StringSlice(names)))
	// What failed in the round before comes last, so that it never takes the whole time of a day.
	slices.SortStableFunc(names, func(a, b string) int { return min(l.failing[a], 1) - min(l.failing[b], 1) })
	jobs := make(chan string)
	var wait sync.WaitGroup
	var dead error
	cut := false
	for worker := range l.set.workers {
		wait.Add(1)
		go func() {
			defer wait.Done()
			for unit := range jobs {
				l.mu.Lock()
				late := worked && !until.IsZero() && l.now().After(until)
				stop := dead != nil || late
				cut = cut || late
				l.mu.Unlock()
				if stop {
					continue
				}
				did, err := l.unit(ctx, worker, s, units[unit], state)
				died := err != nil && killed(ctx, err)
				l.mu.Lock()
				worked = worked || did
				if did && units[unit][0].stream == s.first {
					l.moved[s.name] = true
				}
				if died {
					dead = err
				} else if err != nil {
					failures++
				}
				l.mu.Unlock()
				if !died {
					l.ended(unit, err)
				}
			}
		}()
	}
	for _, unit := range names {
		jobs <- unit
	}
	close(jobs)
	wait.Wait()
	l.cut = l.cut || cut
	if dead != nil {
		return worked, failures, dead
	}
	if l.moved[s.name] {
		// First of all nobody reads what is shut now. Then it is sorted.
		if err := l.hide(ctx, s); err != nil {
			return worked, failures, err
		}
		if err := l.twinsMoved(ctx, s); err != nil {
			return worked, failures, err
		}
		delete(l.moved, s.name)
	}
	return worked, failures, nil
}

// known notes that a file is loaded, for how far its source is.
func (l *loader) known(f rawFile) {
	if !f.source.live {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	at := l.newest[f.source.name]
	at.known = max(at.known, f.ns)
	l.newest[f.source.name] = at
}

// behind gives the newest raw file and the newest loaded one of the source that is furthest
// behind, or of the one with the newest file when none is. One that fetches the past has files of
// any day at any time and is never behind: what fails there is a problem by name.
func (l *loader) behind() (raw, known uint64) {
	for _, at := range l.newest {
		late, most := at.raw-min(at.raw, at.known), raw-min(raw, known)
		if late > most || (late == most && at.raw > raw) {
			raw, known = at.raw, at.known
		}
	}
	return raw, known
}

// how far a source is: the receive times of its newest raw file and of its newest loaded one.
type newest struct{ raw, known uint64 }

// looked is what `unit` went by when it last looked through an hour for what another node has, and what it found.
type looked struct {
	said   string
	filled map[string]string
}

func lookOf(node string, files []rawFile, state unitState) string {
	sum := sha256.New()
	for _, f := range files {
		fmt.Fprintln(sum, f.key, f.etag, state.isYoung(f.slot()), state.breaks[f.key])
	}
	return fmt.Sprintf("%s %x", node, sum.Sum(nil))
}

// filledOf gives the fillers among these files, each with its name.
func (s unitState) filledOf(files []rawFile) map[string]string {
	mine := map[string]string{}
	for _, f := range files {
		if name, filled := s.filled[f.key]; filled {
			mine[f.key] = name
		}
	}
	return mine
}

// unit handles the files of one stream and hour. `state` is read only: it belongs to all workers.
// A key that is loaded and that the list did not name is left alone: raw files are never
// deleted, so a missing one is a list that went wrong.
func (l *loader) unit(ctx context.Context, worker int, s *source, files []rawFile, state unitState) (worked bool, err error) {
	newestFirst(files)
	mine := unitState{done: state.done, held: map[string]bool{}, breaks: map[string]uint64{}, filled: state.filled, again: map[string]bool{},
		settled: l.now().Sub(time.Unix(0, int64(files[0].ns))) > settledAfter,
		young:   uint64(l.now().Add(-onItsWay).UnixNano()) / slotLength}
	for _, f := range files {
		if state.held[f.key] {
			mine.held[f.key] = true
		}
		if n, counted := state.breaks[f.key]; counted {
			mine.breaks[f.key] = n
		}
		if state.again[f.key] {
			mine.again[f.key] = true
		}
	}
	everyNode := s.everyNode(files[0].stream)
	// One file that cannot be read stops nothing but itself: the rest of its stream and hour is
	// loaded, and the first failure is what the round reports.
	var failed error
	plan := planUnit(files, everyNode, mine)
	if len(plan.count) > 0 {
		for _, f := range plan.count {
			n, err := l.see(ctx, f)
			switch {
			case err == nil:
			case killed(ctx, err):
				return false, err
			default:
				// A node whose file cannot be read is not the hour's node while the other node
				// has a file to take. Not written down: the next round reads the file again.
				n = unreadable
				if failed == nil {
					failed = fmt.Errorf("counting %s: %w", f.key, err)
				}
			}
			mine.breaks[f.key] = n
			delete(mine.again, f.key)
		}
		plan = planUnit(files, everyNode, mine)
	}
	// What the picked node lacks inside the hour: fill.go.
	var fill []filler
	look, name := lookOf(plan.node, files, mine), files[0].source.name+" "+files[0].unit()
	l.mu.Lock()
	before, found := l.looked[name]
	l.mu.Unlock()
	// Also what was found then has to be in the lake still: another list of what is kept shut converts it again.
	same := found && before.said == look && maps.Equal(before.filled, mine.filledOf(files))
	keep := func() {
		for _, f := range files {
			if name, filled := mine.filled[f.key]; filled {
				fill = append(fill, filler{file: f, name: name})
			}
		}
	}
	if same {
		// Nothing came since the last look, and an hour that has passed is not read again every round.
		keep()
	} else if slices.ContainsFunc(files, func(f rawFile) bool {
		n, counted := mine.breaks[f.key]
		return !counted || n == unreadable && f.node == plan.node
	}) {
		// An hour of long ago after the disk was lost: nobody knows its breaks any more, and that is not "it has none". Or a
		// file of the picked node that cannot be read now: what it has would count as missing.
		keep()
	} else if plan.node != noNode {
		breaks, near, err := l.breaksOf(ctx, workDB(worker), files, plan.node, mine)
		switch {
		case err == nil:
			fill = fillers(files, plan.node, breaks.holes, breaks.away, near, plan.want, mine)
		case killed(ctx, err):
			return false, err
		default:
			// The hour is loaded all the same, and what filled it before stays.
			if failed == nil {
				failed = fmt.Errorf("looking for what node %s lacks: %w", plan.node, err)
			}
			keep()
		}
	}
	plan.unload = slices.DeleteFunc(plan.unload, func(key string) bool {
		return slices.ContainsFunc(fill, func(one filler) bool { return one.file.key == key })
	})
	for _, key := range plan.unload {
		f, ok := l.fileOf(key)
		if !ok {
			continue
		}
		log.Printf("%s is loaded and another node's file is wanted now: it is taken out", key)
		if err := l.unload(ctx, workDB(worker), f); err != nil {
			return worked, err
		}
		worked = true
	}
	for _, f := range plan.load {
		if mine.breaks[f.key] == unreadable {
			// It is wanted all the same: no other node has these five minutes.
			continue
		}
		_, counted := mine.breaks[f.key]
		if err := l.loadFile(ctx, worker, filler{file: f, uncounted: !counted && len(s.nodes) > 1 && !everyNode}, state.held[f.key]); err != nil {
			if killed(ctx, err) {
				return worked, err
			}
			// What the file left is taken away before the next round: `recover`.
			if failed == nil {
				failed = err
			}
			continue
		}
		worked = true
		l.known(f)
	}
	for _, one := range fill {
		if now, filled := mine.filled[one.file.key]; filled && now == one.name {
			continue
		}
		if err := l.loadFile(ctx, worker, one, state.held[one.file.key]); err != nil {
			if killed(ctx, err) {
				return worked, err
			}
			if failed == nil {
				failed = err
			}
			continue
		}
		worked = true
	}
	if failed == nil {
		l.mu.Lock()
		if l.looked == nil {
			l.looked = map[string]looked{}
		}
		l.looked[name] = looked{look, map[string]string{}}
		for _, one := range fill {
			l.looked[name].filled[one.file.key] = one.name
		}
		l.mu.Unlock()
	}
	return worked, failed
}

// unreadable stands for the breaks of a file that could not be counted: more than any file has.
const unreadable = uint64(1) << 40

// start makes the loader ready: nothing of an earlier one runs or lies about any more.
func (l *loader) start(ctx context.Context) error {
	if len(l.seal) == 0 {
		return wrongSetting{"the loader has no list of the series that are kept shut: seal.go"}
	}
	l.failing, l.failed, l.checked = map[string]int{}, map[string]string{}, map[string]time.Time{}
	l.newest, l.ready, l.moved = map[string]newest{}, map[string]bool{}, map[string]bool{}
	l.past, l.pastAt = map[string][]time.Time{}, map[string]time.Time{}
	l.db.settings = loaderSettings
	if err := l.endLeftovers(ctx); err != nil {
		return err
	}
	if err := l.settle(ctx); err != nil {
		return err
	}
	if err := l.ensure(ctx); err != nil {
		return err
	}
	// Hidden first: `recover` can be refused, and what has to be shut stays shut meanwhile.
	if err := l.recall(ctx); err != nil {
		return err
	}
	if err := l.hide(ctx, l.sources...); err != nil {
		return err
	}
	if err := l.recover(ctx); err != nil {
		return err
	}
	// Every file that began has ended now, so the notes about them can go.
	return l.db.run(ctx, "TRUNCATE TABLE lake_load.began")
}

// What goes with every statement of the loader.
var loaderSettings = map[string]string{
	// A file is converted again under its old name.
	"s3_truncate_on_insert": "1",
	// ClickHouse 26.12 lets a statement use the machine's own role for S3 only when it says so.
	// The loader is the machine's own program: terraform/live/lake/README.md.
	"s3_allow_server_credentials_in_user_queries": "1",
	// Types on one line, so that the columns of a table can be compared as text.
	"print_pretty_type_names": "0",
	"log_comment":             "the loader, apps/lake",
	// No bloom filters. Every file is sorted by ticker and has a page index, so they find nothing
	// that the sort order does not, and they were 11 to 36 percent of a file's bytes.
	"output_format_parquet_write_bloom_filter": "0",
	// The codec is ClickHouse's own, zstd. README.md, "How the Parquet is written", has the levels tried.
	"output_format_compression_level": "9",
}

// round is one turn of `lake load`: the newest hours, now and then both days, one day of the backlog. What was
// not finished of today and yesterday goes on in the next round, and an earlier day waits for them.
func (l *loader) round(ctx context.Context) (worked bool, err error) {
	if err := l.readSealAgain(); err != nil {
		return false, err
	}
	if l.grown {
		if err := l.hide(ctx, l.sources...); err != nil {
			return false, err
		}
		l.grown = false
	}
	if err := l.slide(ctx); err != nil {
		return false, err
	}
	now := l.now().UTC()
	for _, at := range []time.Time{now, now.Add(-time.Hour)} {
		did, _, err := l.pass(ctx, scope{day: at.Truncate(24 * time.Hour), hour: at.Hour()})
		worked = worked || did
		if err != nil {
			return worked, err
		}
	}
	if now.Sub(l.warm) >= warmEvery {
		l.warm = now
		for _, day := range []time.Time{l.today(), l.today().AddDate(0, 0, -1)} {
			did, _, err := l.pass(ctx, l.wholeDay(day))
			worked = worked || did
			if err != nil {
				return worked, err
			}
			if l.cut {
				l.warm = time.Time{}
				return true, l.report(ctx)
			}
		}
	}
	days, err := l.backlogDays(ctx)
	if err != nil {
		return false, err
	}
	for _, day := range days {
		if now.Sub(l.checked[day.Format(time.DateOnly)]) < backlogEvery {
			continue
		}
		did, failures, err := l.pass(ctx, l.wholeDay(day))
		if err != nil {
			return worked || did, err
		}
		if !did {
			// Nothing was left to do there, so the next round takes the day before. A day with
			// work is listed again first. A day where all that is left has failed comes again
			// after `retryEvery`, and does not keep the days before it waiting.
			l.checked[day.Format(time.DateOnly)] = now
			if failures > 0 {
				l.checked[day.Format(time.DateOnly)] = now.Add(retryEvery - backlogEvery)
			}
		}
		worked = true
		break
	}
	return worked, l.report(ctx)
}

func (l *loader) wholeDay(day time.Time) scope {
	return scope{day: day, hour: -1, until: l.now().Add(dayFor)}
}

// readSealAgain reads the list of what is kept shut from its file. Another list than before
// moves what is loaded: every day is listed anew, and a file whose version is another one now is
// converted again (`loader.version`). A list that cannot be read any more ends the round.
func (l *loader) readSealAgain() error {
	if l.sealFile == "" {
		return nil
	}
	lines, err := readSeal(l.sealFile)
	if err != nil || sameSeal(lines, l.seal) {
		return err
	}
	log.Printf("the list of the series that are kept shut has changed: every day is looked at again")
	l.seal, l.checked, l.warm, l.grown = lines, map[string]time.Time{}, time.Time{}, true
	return nil
}

// backlogDays gives the days before yesterday that can have files, the newest first. What is recorded
// while it happens has files of every day since its first. What fetches the past can have some of
// any day in years, so only the days that it has are looked at: a walk over thousands of empty days
// asks ClickHouse so fast that its own log falls behind, and the door waits for that log.
func (l *loader) backlogDays(ctx context.Context) ([]time.Time, error) {
	yesterday := l.today().AddDate(0, 0, -1)
	there := map[time.Time]bool{}
	for _, s := range l.sources {
		if s.live {
			for day := s.since; day.Before(yesterday); day = day.AddDate(0, 0, 1) {
				there[day] = true
			}
			continue
		}
		if l.now().Sub(l.pastAt[s.name]) >= pastEvery {
			days, err := l.pastDays(ctx, s)
			var no *refused
			if err != nil && (killed(ctx, err) || !errors.As(err, &no)) {
				return nil, err
			}
			l.ended("the days of the source "+s.name, err)
			if err == nil {
				l.past[s.name], l.pastAt[s.name] = days, l.now()
			}
		}
		for _, day := range l.past[s.name] {
			if day.Before(yesterday) && !day.Before(s.since) {
				there[day] = true
			}
		}
	}
	days := make([]time.Time, 0, len(there))
	for day := range there {
		days = append(days, day)
	}
	sort.Slice(days, func(i, j int) bool { return days[i].After(days[j]) })
	return days, nil
}

// pastDays lists the days of which a source has files.
func (l *loader) pastDays(ctx context.Context, s *source) (days []time.Time, err error) {
	var found []struct {
		Day string `json:"day"`
	}
	if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT DISTINCT extract(_path, '/date=([0-9-]{10})/') AS day FROM s3(%s, 'One') ORDER BY day",
		text(l.set.url(s.bucket, s.prefix+"date=*/hour=*/stream="+s.streams+"/**"))), &found); err != nil {
		return nil, fmt.Errorf("the list of the days of %s: %w", s.name, err)
	}
	for _, one := range found {
		if day, err := time.Parse(time.DateOnly, one.Day); err == nil {
			days = append(days, day)
		}
	}
	return days, nil
}

// report writes the row that `lake health` reads: how far the loader is, and what keeps failing.
func (l *loader) report(ctx context.Context) error {
	var problems []string
	for unit, rounds := range l.failing {
		if rounds >= patience {
			problems = append(problems, fmt.Sprintf("%s failed %d rounds in a row: %s", unit, rounds, l.failed[unit]))
		}
	}
	sort.Strings(problems)
	if len(problems) > 5 {
		problems = append(problems[:5], fmt.Sprintf("and %d more: journalctl -u ktrader-lake", len(problems)-5))
	}
	quoted := make([]string, len(problems))
	for i, problem := range problems {
		quoted[i] = text(problem)
	}
	// Fields that nobody expected, in the files of today and yesterday. Converting a file again
	// with SQL that knows the field takes it out of the sum.
	raw, known := l.behind()
	return l.db.run(ctx, fmt.Sprintf(`INSERT INTO lake_load.pass SELECT %d, %d, %d,
    (SELECT sum(unknown_fields) FROM lake.loaded_fast WHERE _partition_id >= '%s'), [%s]::Array(String)`,
		l.now().UnixMilli(), raw, known, l.today().AddDate(0, 0, -1).Format("20060102"), strings.Join(quoted, ", ")))
}

// run is `lake load`: it goes on until it is told to stop. ClickHouse may not be up yet, or go
// away for a while: it starts anew then, as after a kill.
func (l *loader) run(ctx context.Context) error {
	failed := 0
	for {
		err := l.start(ctx)
		for err == nil {
			failed = 0
			var worked bool
			if worked, err = l.round(ctx); err == nil && !worked {
				err = sleep(ctx, idle)
			}
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		log.Printf("lake load starts anew in %s: %v", idle, err)
		if failed++; failed >= patience {
			l.tell(ctx, fmt.Sprintf("the loader could not start or end a round %d times in a row: %v", failed, err))
		}
		if err := sleep(ctx, idle); err != nil {
			return err
		}
	}
}

// tell writes a problem where `lake health` reads it, for a loader that cannot get as far as a
// round's end. As well as it can: the problem may be ClickHouse itself, and the log has it too.
func (l *loader) tell(ctx context.Context, problem string) {
	raw, known := l.behind()
	for _, statement := range []string{
		"CREATE DATABASE IF NOT EXISTS " + ownDB,
		passTable,
		fmt.Sprintf("INSERT INTO lake_load.pass SELECT %d, %d, %d, 0, [%s]", l.now().UnixMilli(), raw, known, text(problem)),
	} {
		if err := l.db.run(ctx, statement); err != nil {
			log.Printf("the problem could not be written down for lake health: %v", err)
			return
		}
	}
}

func sleep(ctx context.Context, d time.Duration) error {
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-time.After(d):
		return nil
	}
}
