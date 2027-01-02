package match

// A pair that a list once named and that the matcher takes back gets a row of kind `no`. The recorder of
// Polymarket (`apps/tape/poly_match.go`) needs it: a row that only leaves the list ends nothing there, because a
// row also leaves when Kalshi closes, hours before Polymarket's result.

// No is the kind of a pair that was listed and is none. Only Result.Refuted holds such rows, and match.jsonl after it.
const No Kind = "no"

// Twins are the rows that name a twin: a list as it stands in match.jsonl without its `no` rows.
func Twins(rows []Row) []Row {
	kept := make([]Row, 0, len(rows))
	for _, r := range rows {
		if r.Kind != No {
			kept = append(kept, r)
		}
	}
	return kept
}

// decided is what one run knows about the pairs that it did not list.
type decided struct {
	// rest are the Polymarket markets that no rule claims as its own, so a judge has the word on them.
	rest map[string]bool
	// waiting are the pairs that nobody has answered, and judged the tokens that an answer gave a twin (before oneTwin).
	waiting, judged map[string]bool
}

// refuted returns the `no` rows that follow from the list before this run.
//
// A pair is taken back only by the matcher's own word, never by a silence: its Polymarket market is still listed
// and the never list keeps it out, or both markets are still listed and the rules or the stored answer no longer
// give the pair. So these end nothing: a market that closed, a pair whose answer is missing, and a pair whose
// answer stands and that only fell out of the candidates.
//
// A `no` stays on the list while Polymarket lists the market. The recorder may be down for the run that says it
// first, and takes up again after its start what it followed before.
func refuted(before, rows []Row, in Input, d decided) []Row {
	token := func(r Row) string { return r.AssetID + "|" + r.KalshiTicker }
	now := map[string]bool{}
	for _, r := range rows {
		now[token(r)] = true
	}
	polys, kalshis := map[string]Poly{}, map[string]Kalshi{}
	for _, p := range in.Polys {
		polys[p.ConditionID] = p
	}
	for _, k := range in.Kalshis {
		kalshis[k.Ticker] = k
	}
	var out []Row
	for _, r := range before {
		p, polyListed := polys[r.ConditionID]
		if now[token(r)] || !polyListed {
			continue
		}
		now[token(r)] = true
		k, kalshiListed := kalshis[r.KalshiTicker]
		_, never := BlockedPoly(p)
		if kalshiListed && !never {
			_, never = BlockedKalshi(k)
		}
		pair := Pair{Poly: p, Kalshi: k}
		why := "Listed before, and the matcher no longer pairs the two."
		switch {
		case never:
			// The words of a topic that is kept out do not go on into the lake.
			why = "Listed before, and the never list keeps it out now."
		case r.Kind == No:
			why = r.Why
		case !kalshiListed || d.waiting[pair.Key()]:
			continue
		case r.Family == "model" && d.rest[r.ConditionID] && !d.judged[token(r)]:
			// Nobody took the answer back unless the stored one says so.
			verdict, known := in.Answers.Get(pair)
			if !known {
				continue
			}
			stands := false
			for _, row := range verdict.rows(pair) {
				stands = stands || token(row) == token(r)
			}
			if stands {
				continue
			}
		}
		r.Kind, r.Differs, r.Why = No, "", why
		out = append(out, r)
	}
	sortRows(out)
	return out
}

// Late says how long after both markets were open the rows came that `before` did not have: how many rows are new,
// how many of them came more than `limit` milliseconds after their `from_ts`, and the longest time. `now` is when
// the list was written, in milliseconds since 1970. A row that came before its opening is not late.
func Late(before, rows []Row, now, limit int64) (fresh, late int, longest int64) {
	had := map[string]bool{}
	for _, r := range before {
		had[r.AssetID] = true
	}
	for _, r := range rows {
		if had[r.AssetID] {
			continue
		}
		fresh++
		if took := now - r.FromTS; took > longest {
			longest = took
		}
		if now-r.FromTS > limit {
			late++
		}
	}
	return fresh, late, longest
}
