// Which files of one stream and hour are loaded. The contract: one node for each stream and
// hour, the one with fewer `gap` and `disconnected` notes, and the other's file where one is
// missing. No ClickHouse in here: plan_test.go tries every rule.
package main

import "sort"

// done: the file is loaded whole, with the etag and the version that it has now.
// held: the file has a row in `loaded`, whatever its etag. Its rows are in the tables.
// breaks: how many `gap` and `disconnected` notes the file holds. Missing: nobody counted yet.
type unitState struct {
	done   map[string]bool
	held   map[string]bool
	breaks map[string]uint64
	// The hour ended long ago. A node that is loaded whole then stays, and no file is read
	// again to count its notes: reading old raw files costs money.
	settled bool
}

type unitPlan struct {
	// Files whose notes have to be counted before a node can be picked. When it is not empty
	// the rest is empty: count, then plan again.
	count []rawFile
	load  []rawFile
	// Keys that are loaded and are not wanted (any more).
	unload []string
}

// wanted gives the files to load when `node` is picked: all of its files, and for each
// five-minute slot that it has no file of, the files of the first other node that has one.
func wanted(files []rawFile, node string) []rawFile {
	has := map[uint64]bool{}
	for _, f := range files {
		if f.node == node {
			has[f.slot()] = true
		}
	}
	filler := map[uint64]string{}
	for _, f := range files {
		if has[f.slot()] {
			continue
		}
		if now, found := filler[f.slot()]; !found || f.node < now {
			filler[f.slot()] = f.node
		}
	}
	var want []rawFile
	for _, f := range files {
		if f.node == node || (!has[f.slot()] && filler[f.slot()] == f.node) {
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

// pick gives the node with the fewest breaks. A slot that a node has no file of counts as one
// break, so a node that was away is not picked for its silence. A tie goes to `stay`, the node
// that is loaded already, and then to the first name.
func pick(files []rawFile, breaks map[string]uint64, stay string) string {
	slots := map[uint64]bool{}
	for _, f := range files {
		slots[f.slot()] = true
	}
	best, bestScore := "", uint64(0)
	for _, node := range nodesOf(files) {
		score := uint64(0)
		has := map[uint64]bool{}
		for _, f := range files {
			if f.node == node {
				score += breaks[f.key]
				has[f.slot()] = true
			}
		}
		score += uint64(len(slots) - len(has))
		if best == "" || score < bestScore || (score == bestScore && node == stay) {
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
	switch {
	case everyNode || len(nodesOf(files)) == 1:
		want = files
	default:
		// The node that most loaded files are of.
		stay, most := "", 0
		count := map[string]int{}
		for _, f := range files {
			if state.held[f.key] {
				count[f.node]++
				if count[f.node] > most || (count[f.node] == most && f.node < stay) {
					stay, most = f.node, count[f.node]
				}
			}
		}
		if state.settled && stay != "" {
			if kept := wanted(files, stay); sameKeys(kept, state.held) {
				want = kept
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
		want = wanted(files, pick(files, state.breaks, stay))
	}
	plan := unitPlan{}
	keep := map[string]bool{}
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
