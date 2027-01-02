// Which files of one stream and hour are loaded. The contract: one node for each stream and
// hour, the one with fewer `gap` and `disconnected` notes, and the other's file where one is
// missing. What the picked node lacks inside a file comes from the other one line by line: fill.go.
// No ClickHouse in here: plan_test.go tries every rule.
//
// Read more widely than the contract's words, which name two notes: a break is every sign that
// a node was away. So `stopped` counts as well (load.go, `countSQL`), and `pick` says what else.
package main

import "sort"

// done: the file is loaded whole, with the etag and the version that it has now.
// held: the file has a row in `loaded`, whatever its etag. Its rows are in the tables.
// breaks: how many `gap` and `disconnected` notes the file holds. Missing: nobody counted yet.
type unitState struct {
	done   map[string]bool
	held   map[string]bool
	breaks map[string]uint64
	// Counted by an older rule that missed a break (`breakRule`): counted once more, in a settled hour too.
	again map[string]bool
	// Loaded as a filler (fill.go), with the etag and the version that the file has now: the filler's name.
	filled map[string]string
	// The hour ended long ago. A node that is loaded whole then stays, and no file is read
	// again to count its notes: reading old raw files costs money.
	settled bool
	// The first five minutes whose files may still be on their way: those that ended less than
	// `onItsWay` ago. 0: none. Both recorders put a file up at the same moment, and a list sees
	// one of them first. Such a slot is neither a break of the node that lacks it nor filled
	// from the other node yet, or the hour's node would change with every file.
	young uint64
}

func (s unitState) isYoung(slot uint64) bool { return s.young != 0 && slot >= s.young }

type unitPlan struct {
	// Files whose notes have to be counted before a node can be picked. When it is not empty
	// the rest is empty: count, then plan again.
	count []rawFile
	load  []rawFile
	// Keys that are loaded and are not wanted (any more).
	unload []string
	// The node that was picked, and the keys of all files that are wanted whole. `noNode`: there was nothing to pick.
	node string
	want map[string]bool
}

// noNode is no name of a node: the files from before a recorder had nodes are those of the node "".
const noNode = "?"

// wanted gives the files to load when `node` is picked: all of its files, and for each
// five-minute slot that it has no file of, the files of the first other node that has one.
// `young`: says of a slot whether the node's own file may still come. Nothing fills it then.
func wanted(files []rawFile, node string, young func(slot uint64) bool) []rawFile {
	has := map[uint64]bool{}
	for _, f := range files {
		if f.node == node {
			has[f.slot()] = true
		}
	}
	filler := map[uint64]string{}
	for _, f := range files {
		if has[f.slot()] || young(f.slot()) {
			continue
		}
		if now, found := filler[f.slot()]; !found || f.node < now {
			filler[f.slot()] = f.node
		}
	}
	var want []rawFile
	for _, f := range files {
		if filled, found := filler[f.slot()]; f.node == node || (found && filled == f.node) {
			want = append(want, f)
		}
	}
	return want
}

func nodesOf(files []rawFile) []string {
	seen := map[string]bool{}
	var nodes []string
	for _, f := range files {
		if !seen[f.node] {
			seen[f.node] = true
			nodes = append(nodes, f.node)
		}
	}
	sort.Strings(nodes)
	return nodes
}

// pick gives the node with the fewest breaks. A tie goes to `stay`, the node that is loaded
// already, and then to the first name. Beside the notes that a file holds these count as one
// break each, because the node was away and wrote no note of it:
//
//   - five minutes that the node has no file of, unless its file may still come (`young`);
//   - a file that a crash cut off (`.cut`).
func pick(files []rawFile, breaks map[string]uint64, stay string, young func(slot uint64) bool) string {
	slots := map[uint64]bool{}
	for _, f := range files {
		if !young(f.slot()) {
			slots[f.slot()] = true
		}
	}
	best, bestScore := noNode, uint64(0)
	for _, node := range nodesOf(files) {
		score := uint64(0)
		has := map[uint64]bool{}
		for _, f := range files {
			if f.node != node {
				continue
			}
			score += breaks[f.key]
			if f.cut {
				score++
			}
			if slots[f.slot()] {
				has[f.slot()] = true
			}
		}
		score += uint64(len(slots) - len(has))
		if best == noNode || score < bestScore || (score == bestScore && node == stay) {
			best, bestScore = node, score
		}
	}
	return best
}

func sameKeys(files []rawFile, keys map[string]bool) bool {
	if len(files) != len(keys) {
		return false
	}
	for _, f := range files {
		if !keys[f.key] {
			return false
		}
	}
	return true
}

// planUnit says what to do for the files of one stream and hour, all nodes together.
// `everyNode`: the stream is loaded from every node (`source.everyNode`).
func planUnit(files []rawFile, everyNode bool, state unitState) unitPlan {
	var want []rawFile
	node := noNode
	switch {
	case everyNode || len(nodesOf(files)) == 1:
		want = files
	default:
		// In an hour of long ago also a file that came late. When none is counted the disk was lost, and then none is read.
		var again []rawFile
		for _, f := range files {
			if _, counted := state.breaks[f.key]; state.again[f.key] || (!counted && len(state.breaks) > 0) {
				again = append(again, f)
			}
		}
		if len(again) > 0 && state.settled {
			return unitPlan{count: again}
		}
		// The node that most loaded files are of.
		stay, most := noNode, 0
		count := map[string]int{}
		for _, f := range files {
			if _, filler := state.filled[f.key]; state.held[f.key] && !filler {
				count[f.node]++
				if count[f.node] > most || (count[f.node] == most && f.node < stay) {
					stay, most = f.node, count[f.node]
				}
			}
		}
		if state.settled && stay != noNode {
			whole := map[string]bool{}
			for key := range state.held {
				if _, filler := state.filled[key]; !filler {
					whole[key] = true
				}
			}
			if kept := wanted(files, stay, state.isYoung); sameKeys(kept, whole) {
				want, node = kept, stay
				break
			}
		}
		var count2 []rawFile
		for _, f := range files {
			if _, counted := state.breaks[f.key]; !counted {
				count2 = append(count2, f)
			}
		}
		if len(count2) > 0 {
			return unitPlan{count: count2}
		}
		node = pick(files, state.breaks, stay, state.isYoung)
		want = wanted(files, node, state.isYoung)
	}
	keep := map[string]bool{}
	plan := unitPlan{node: node, want: keep}
	for _, f := range want {
		keep[f.key] = true
		if !state.done[f.key] {
			plan.load = append(plan.load, f)
		}
	}
	for key := range state.held {
		if !keep[key] {
			plan.unload = append(plan.unload, key)
		}
	}
	sort.Strings(plan.unload)
	return plan
}
