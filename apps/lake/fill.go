// A gap inside an hour, filled from the other node. plan.go picks one node for a stream and hour. Where that
// one was away for a while, this file finds the messages that it lacks and another node has, and they are
// loaded beside its own. So the lake is whole when the two nodes together are.
//
//   - a hole is a stretch of time in which the picked node was away, worked out from its own notes (`spansOf`)
//     and made wider (`holesOf`): too wide costs nothing, because of the next point;
//   - of the other node's files in a hole only those lines are loaded whose content the picked node does not
//     have (`source.content`). `sid`, `seq` and the time of receipt belong to one connection and do not count;
//   - Coinbase packs the changes of its book for each connection by itself, so there is nothing to compare. Of those
//     (`source.packed`) every line between the picked node's two messages is taken, and none beside them;
//   - a line keeps its `node`, `src_key` and `src_line`: that is the mark of a filled row. In `loaded` the
//     file's `version` ends in `.fill-<hash>`, and `lines` is how many lines were missing, often 0. The hash
//     names the holes and the files that were compared, so a file that comes late is taken into account;
//   - `lake holes <day>` lists where each node was away, and what neither of them has.
//
// Left as it is: the hour's edge. Two hours can have two nodes, and a message that the two received on
// different sides of a full hour, a few milliseconds of it, can be there twice or not at all.
//
// Decision of 2 January 2027 (the session that made one service of the recorders; no ADR number: cloud
// session). What was not chosen: loading both nodes whole doubles 89 GB a day of Parquet, and every reader of a
// book would have to join them. Joining the raw files into a third copy costs the same and hides the origin.
package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

// breakEvents are the recorder's notes that say a node was away or did not have everything.
//
//	connected     it was away before this. Alone in an hour it says that the hour before ended with a break
//	lacking       it does not hold every book yet, once a minute after `connected`: a start needs 85 minutes until
//	              it knows every combo (apps/tape). No sign in an hour that the hour before had the break
var breakEvents = []string{"gap", "disconnected", "stopped", "connected", "lacking"}

// breakRule is the number of that list in `lake_load.seen`. 0 had no `connected` and no `lacking`: a node that was away
// over a full hour has nothing else in the next hour's first file, so a 0 that was counted there is counted again.
const breakRule = 1

// span is a stretch of time, both ends included, in ns since 1970.
type span struct{ from, to uint64 }

// endless stands for "until the node says something again".
const endless = ^uint64(0)

func (s span) meets(from, to uint64) bool { return s.from <= to && from <= s.to }

// mark is a note that a node was away, with the last message before it and the first one after it. 0: none.
type mark struct {
	Event  string `json:"event"`
	At     uint64 `json:"at"`
	Before uint64 `json:"before"`
	After  uint64 `json:"after"`
}

// cutMark stands in for the note that a recorder which crashed could not write.
const cutMark = "cut"

const (
	// How far apart two nodes can receive one message, many times over.
	apart = uint64(2 * time.Second)
	// A `gap` is noted when the next message of that subscription comes, and a quiet one waits for it.
	gapReach = uint64(time.Minute)
	// How long after a break the books are whole again at the soonest. Until then recorders say `lacking`, but not
	// those of before 3 January 2027.
	booksReach = uint64(5 * time.Minute)
	// `lacking` comes once a minute.
	lackingReach = uint64(70 * time.Second)
)

func holdsBooks(stream string) bool {
	return strings.HasPrefix(stream, "books-") || stream == "perps-books"
}

// spansOf gives when the node was away, as exactly as its notes say.
func spansOf(marks []mark) []span {
	var all []span
	for _, m := range marks {
		to := m.After
		if to == 0 {
			to = endless
		}
		switch m.Event {
		case "gap":
			all = append(all, span{m.At - min(m.At, uint64(time.Second)), m.At})
		case "lacking":
			all = append(all, span{m.At - min(m.At, lackingReach), m.At})
		default:
			all = append(all, span{m.Before, to})
		}
	}
	return joined(all)
}

// holesOf gives where the other node's messages are compared.
func holesOf(stream string, marks []mark) []span {
	var all []span
	for _, m := range marks {
		before, to := apart, endless
		if m.After != 0 {
			to = m.After + apart
		}
		switch {
		case m.Event == "gap":
			before = gapReach
		case m.Event == "lacking":
			m.Before, before, to = m.At, lackingReach, m.At+lackingReach
		case holdsBooks(stream) && m.After != 0:
			to = m.After + booksReach
		}
		all = append(all, span{m.Before - min(m.Before, before), to})
	}
	return joined(all)
}

// joined sorts spans and makes one of those that meet.
func joined(all []span) (out []span) {
	sort.Slice(all, func(i, j int) bool { return all[i].from < all[j].from })
	for _, one := range all {
		if last := len(out) - 1; last >= 0 && one.from <= out[last].to {
			out[last].to = max(out[last].to, one.to)
		} else {
			out = append(out, one)
		}
	}
	return out
}

// Every node was away at once. `lake holes` has said when.
var lost = errors.New("no node has what was sent then")

// shared gives the stretches that lie in a span of both lists.
func shared(a, b []span) (out []span) {
	for _, one := range a {
		for _, two := range b {
			if one.meets(two.from, two.to) {
				out = append(out, span{max(one.from, two.from), min(one.to, two.to)})
			}
		}
	}
	return joined(out)
}

// nearBreaks gives the files of `node` in which its breaks can be seen: those with a note of one or without an
// end, and their neighbours, and the neighbours of five minutes that it has no file of.
func nearBreaks(files []rawFile, node string, state unitState) (near []rawFile) {
	has, there, bad := map[uint64]bool{}, map[uint64]bool{}, map[uint64]bool{}
	for _, f := range files {
		there[f.slot()] = true
		if f.node == node {
			has[f.slot()] = true
			if f.cut || state.breaks[f.key] > 0 {
				bad[f.slot()] = true
			}
		}
	}
	for slot := range there {
		if !has[slot] && !state.isYoung(slot) {
			bad[slot] = true
		}
	}
	for _, f := range files {
		if f.node == node && state.breaks[f.key] != unreadable && (bad[f.slot()-1] || bad[f.slot()] || bad[f.slot()+1]) {
			near = append(near, f)
		}
	}
	return near
}

// breaksOf reads the files of `node` in which its breaks can be seen, and gives those breaks. It goes on with every file that
// a hole reaches into, until there is no other one: a message in a file that was not read would count as missing.
func (l *loader) breaksOf(ctx context.Context, work string, files []rawFile, node string, state unitState) (found breaks, near []rawFile, err error) {
	s, stream := files[0].source, files[0].stream
	read := map[string]bool{}
	for more := nearBreaks(files, node, state); len(more) > 0; {
		if err := l.compareWith(ctx, work, more, len(near) == 0); err != nil {
			return breaks{}, nil, err
		}
		marks, err := l.marks(ctx, work, "1")
		if err != nil {
			return breaks{}, nil, err
		}
		found = breaks{holes: holesOf(stream, marks), away: spansOf(marks)}
		if s.packs != nil && s.packs(stream) {
			// A connection that gives its heartbeat and no book is away as far as the book goes.
			if marks, err = l.marks(ctx, work, "packed"); err != nil {
				return breaks{}, nil, err
			}
			found.away = spansOf(marks)
			found.holes = joined(append(found.holes, found.away...))
		}
		for _, f := range more {
			read[f.key] = true
		}
		near, more = append(near, more...), nil
		for _, f := range files {
			if f.node != node || read[f.key] || state.breaks[f.key] == unreadable {
				continue
			}
			// The neighbours too: two nodes can receive one message on two sides of the five minutes.
			from, to := (f.slot()-1)*slotLength, (f.slot()+2)*slotLength
			if slices.ContainsFunc(found.holes, func(hole span) bool { return hole.meets(from, to) }) {
				more = append(more, f)
			}
		}
	}
	return found, near, nil
}

// breaks of a node: where the other node's messages are compared, and when this one was away for what cannot be compared.
type breaks struct{ holes, away []span }

// filler is another node's file of which the lines are loaded that the picked node lacks.
type filler struct {
	file  rawFile
	holes []span
	// When the picked node was away, for what cannot be compared (`source.packed`).
	away []span
	// Ends the file's version: another hole, or another file to compare with, gives another one.
	name string
	// Nobody counted the notes of this file yet, and loading it does.
	uncounted bool
}

// fillers gives the files that reach into a hole, one node for each five minutes: the one with the fewest breaks.
// `whole`: the keys of the files that are loaded whole.
func fillers(files []rawFile, node string, holes, away []span, near []rawFile, whole map[string]bool, state unitState) (all []filler) {
	if len(holes) == 0 {
		return nil
	}
	score := func(slot uint64, node string) (n uint64) {
		for _, f := range files {
			if f.slot() == slot && f.node == node {
				n += state.breaks[f.key]
				if f.cut {
					// A moment after the last message, or that one would count as the first after the crash.
					n++
				}
			}
		}
		return n
	}
	best := map[uint64]string{}
	for _, f := range files {
		if f.node == node || state.breaks[f.key] == unreadable {
			continue
		}
		now, found := best[f.slot()]
		mine, its := score(f.slot(), f.node), score(f.slot(), now)
		if !found || mine < its || (mine == its && f.node < now) {
			best[f.slot()] = f.node
		}
	}
	filledWhole := map[uint64]bool{}
	for _, f := range files {
		if whole[f.key] && f.node != node {
			filledWhole[f.slot()] = true
		}
	}
	for _, f := range files {
		slot := f.slot()
		if f.node == node || state.isYoung(slot) || filledWhole[slot] || best[slot] != f.node {
			continue
		}
		one := filler{file: f}
		for _, hole := range holes {
			// Its part in these five minutes alone, or a hole that grows would have every filler of the hour written again.
			if from, to := slot*slotLength, (slot+1)*slotLength; hole.meets(from, to) {
				one.holes = append(one.holes, span{max(hole.from, from), min(hole.to, to)})
			}
		}
		if len(one.holes) == 0 {
			continue
		}
		one.away = shared(away, one.holes)
		var said []string
		for _, n := range near {
			if n.slot()+1 >= slot && n.slot() <= slot+1 {
				said = append(said, n.key+" "+n.etag)
			}
		}
		slices.Sort(said)
		sum := sha256.Sum256([]byte(fmt.Sprintf("%v %v %s", one.holes, one.away, strings.Join(said, "\n"))))
		one.name = hex.EncodeToString(sum[:6])
		all = append(all, one)
	}
	return all
}

// fillMark stands between a file's own version and the filler's name.
const fillMark = ".fill-"

// SQL over `line`, as it stands in a raw file.
const (
	lineAt    = `toUInt64OrZero(substring(line, 1, greatest(position(line, '\t'), 1) - 1))`
	lineBody  = `substring(line, position(line, '\t') + 1)`
	lineNote  = `if(position(line, '"type":"tape"') > 0 AND JSONExtractString(` + lineBody + `, 'type') = 'tape', JSONExtractString(` + lineBody + `, 'event'), '')`
	nearTable = ` (recv UInt64, event String, content UInt128, packed UInt8) ENGINE = Memory`
)

// contentOf is SQL over `line`: a number that is the same for one message on every node.
func (s *source) contentOf() string {
	content := lineBody
	if s.content != "" {
		content = strings.ReplaceAll(s.content, "{body}", lineBody)
	}
	return "reinterpretAsUInt128(sipHash128(" + content + "))"
}

// packedOf is SQL over `line`: 1 for a frame that no other node has in the same form.
func (s *source) packedOf() string {
	if s.packed == "" {
		return "0"
	}
	return strings.ReplaceAll(s.packed, "{body}", lineBody)
}

// talk is SQL over `line`: 1 for a line that is no message of the source, or its answer to a command.
func (s *source) talkOf() string {
	talk := "line = '' OR " + lineNote + " != ''"
	if s.talk != "" {
		talk += " OR " + strings.ReplaceAll(s.talk, "{body}", lineBody)
	}
	return talk
}

// compareWith adds files of one node to the worker's table `near`. `first`: the table is made anew.
func (l *loader) compareWith(ctx context.Context, work string, near []rawFile, first bool) error {
	if first {
		if err := l.db.run(ctx, "CREATE OR REPLACE TABLE "+work+".near"+nearTable); err != nil {
			return err
		}
	}
	s := near[0].source
	for _, f := range near {
		if _, err := l.stage(ctx, work, f); err != nil {
			return err
		}
		statements := []string{fmt.Sprintf("INSERT INTO %[1]s.near SELECT %[2]s, %[3]s, if(%[4]s, 0, %[5]s), %[6]s FROM %[1]s.raw_lines WHERE line != '' AND %[2]s != 0 AND (%[3]s != '' OR NOT (%[4]s))",
			work, lineAt, lineNote, s.talkOf(), s.contentOf(), s.packedOf())}
		if f.cut {
			// A moment after the last message, or that one would count as the first after the crash.
			statements = append(statements, fmt.Sprintf("INSERT INTO %[1]s.near SELECT max(%[2]s) + 1, '%[3]s', 0, 0 FROM %[1]s.raw_lines HAVING count() > 0", work, lineAt, cutMark))
		}
		for _, statement := range statements {
			if err := l.db.run(ctx, statement); err != nil {
				return err
			}
		}
	}
	return nil
}

// marks gives the node's breaks in the files that `near` holds, each with the last frame before it and the first one after it.
// `which` is SQL for the frames that count.
func (l *loader) marks(ctx context.Context, work, which string) (marks []mark, err error) {
	heard := fmt.Sprintf("(SELECT 1 AS one, recv FROM %s.near WHERE event = '' AND %s)", work, which)
	err = l.db.rows(ctx, "", fmt.Sprintf(`SELECT notes.event AS event, notes.recv AS at, before.recv AS before, after.recv AS after
FROM (SELECT 1 AS one, event, recv FROM %[1]s.near WHERE event IN (%[2]s)) AS notes
ASOF LEFT JOIN %[3]s AS before ON before.one = notes.one AND before.recv <= notes.recv
ASOF LEFT JOIN %[3]s AS after ON after.one = notes.one AND after.recv >= notes.recv
ORDER BY at, event`, work, texts(append([]string{cutMark}, breakEvents...)), heard), &marks)
	return marks, err
}

// onlyMissing leaves of the staged lines of a filler those that lie in a hole and that the picked node does not
// have: its files are in `near`. It gives how many those are.
func (l *loader) onlyMissing(ctx context.Context, work string, f filler) (fileCount, error) {
	var inHole []string
	for _, hole := range f.holes {
		inHole = append(inHole, fmt.Sprintf("%s BETWEEN %d AND %d", lineAt, hole.from, hole.to))
	}
	// Without the moment of the last message before and of the first one after it.
	between := []string{"0"}
	for _, away := range f.away {
		between = append(between, fmt.Sprintf("(%[1]s > %[2]d AND %[1]s < %[3]d)", lineAt, away.from, away.to))
	}
	for _, statement := range []string{
		fmt.Sprintf("CREATE OR REPLACE TABLE %[1]s.missing ENGINE = Memory AS SELECT * FROM %[1]s.raw_lines WHERE (%[2]s) AND NOT (%[3]s) AND if(%[5]s, %[6]s, %[4]s NOT IN (SELECT content FROM %[1]s.near WHERE event = ''))",
			work, strings.Join(inHole, " OR "), f.file.source.talkOf(), f.file.source.contentOf(), f.file.source.packedOf(), strings.Join(between, " OR ")),
		"TRUNCATE TABLE " + work + ".raw_lines",
		fmt.Sprintf("INSERT INTO %[1]s.raw_lines SELECT * FROM %[1]s.missing", work),
		"DROP TABLE " + work + ".missing",
	} {
		if err := l.db.run(ctx, statement); err != nil {
			return fileCount{}, err
		}
	}
	var counts []fileCount
	if err := l.db.rows(ctx, "", fmt.Sprintf("SELECT count() AS lines, 0 AS blank, 0 AS breaks FROM %s.raw_lines", work), &counts); err != nil {
		return fileCount{}, err
	}
	return counts[0], nil
}

// holes is `lake holes <day>`: for each stream and hour of the day in which a node was away or lacked books, when that was, and
// the stretches in which every node did. What came then can be lost. It ends with 1 when there is one.
// It reads the raw files anew and prints times and counts, never a message.
func (l *loader) holes(ctx context.Context, day time.Time, out io.Writer) error {
	l.db.settings = loaderSettings
	work := ownDB + "_holes"
	for _, statement := range []string{"CREATE DATABASE IF NOT EXISTS " + ownDB, "CREATE DATABASE IF NOT EXISTS " + work} {
		if err := l.db.run(ctx, statement); err != nil {
			return err
		}
	}
	if err := l.db.run(ctx, "CREATE TABLE IF NOT EXISTS "+work+".raw_lines"+rawLinesTable); err != nil {
		return err
	}
	gone, away, units := 0, 0, 0
	for _, s := range l.sources {
		if len(s.nodes) < 2 || day.Before(s.since) {
			continue
		}
		files, err := l.list(ctx, s, scope{day: day, hour: -1})
		if err != nil {
			return err
		}
		counts, err := l.countAll(ctx, files)
		if err != nil {
			return err
		}
		// A node without any file of the day did not run then, and is no backup that failed.
		nodes := nodesOf(files)
		byUnit := map[string][]rawFile{}
		for _, f := range files {
			byUnit[f.unit()] = append(byUnit[f.unit()], f)
		}
		names := make([]string, 0, len(byUnit))
		for unit := range byUnit {
			names = append(names, unit)
		}
		sort.Strings(names)
		for _, unit := range names {
			units++
			mine := byUnit[unit]
			begin := uint64(day.Add(time.Duration(mine[0].hour) * time.Hour).UnixNano())
			hour := span{begin, min(begin+uint64(time.Hour), uint64(l.now().Add(-onItsWay).UnixNano()))}
			state := newState()
			state.young = uint64(l.now().Add(-onItsWay).UnixNano()) / slotLength
			for _, f := range mine {
				state.breaks[f.key] = counts[f.key].Breaks
			}
			var all []span
			var said []string
			for i, node := range nodes {
				spans := []span{hour}
				if slices.Contains(nodesOf(mine), node) {
					found, _, err := l.breaksOf(ctx, work, mine, node, state)
					if err != nil {
						return err
					}
					spans = shared(found.away, []span{hour})
				}
				if len(spans) > 0 {
					said = append(said, fmt.Sprintf("  node %s was away or lacked books: %s", orNone(node), clock(spans)))
				}
				if i == 0 {
					all = spans
				} else {
					all = shared(all, spans)
				}
			}
			if len(said) == 0 {
				continue
			}
			away++
			fmt.Fprintf(out, "%s\n%s\n", unit, strings.Join(said, "\n"))
			if len(all) > 0 {
				gone++
				fmt.Fprintf(out, "  NO NODE was whole: %s\n", clock(all))
			}
		}
	}
	if units == 0 {
		fmt.Fprintf(out, "%s: no raw file of a recorder with two nodes\n", day.Format(time.DateOnly))
		return differs
	}
	fmt.Fprintf(out, "%s: %d streams and hours, %d in which a node was away, %d in which all were\n", day.Format(time.DateOnly), units, away, gone)
	if gone > 0 {
		return lost
	}
	return nil
}

// countAll reads raw files, several at a time.
func (l *loader) countAll(ctx context.Context, files []rawFile) (map[string]fileCount, error) {
	counts, failed := make([]fileCount, len(files)), make([]error, len(files))
	jobs := make(chan int)
	var wait sync.WaitGroup
	for range l.set.workers {
		wait.Go(func() {
			for i := range jobs {
				counts[i], failed[i] = l.countRaw(ctx, files[i])
			}
		})
	}
	for i := range files {
		jobs <- i
	}
	close(jobs)
	wait.Wait()
	byKey := map[string]fileCount{}
	for i, f := range files {
		if failed[i] != nil {
			return nil, fmt.Errorf("reading %s again: %w", f.key, failed[i])
		}
		byKey[f.key] = counts[i]
	}
	return byKey, nil
}

func orNone(node string) string {
	if node == "" {
		return "without a name"
	}
	return node
}

func clock(spans []span) string {
	said := make([]string, len(spans))
	for i, one := range spans {
		said[i] = fmt.Sprintf("%s to %s", time.Unix(0, int64(one.from)).UTC().Format("15:04:05.000"), time.Unix(0, int64(one.to)).UTC().Format("15:04:05.000"))
	}
	return strings.Join(said, ", ")
}
