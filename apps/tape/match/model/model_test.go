package model

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/macanderson/ktrader/apps/tape/match"
)

// The pair is made up. The stand-in speaks the Messages API as far as the judge reads it.

func madePair() match.Pair {
	return match.Pair{
		Poly: match.Poly{ConditionID: "0xi", EventTitle: "Quillco IPO", Question: "Will Quillco IPO before July 2027?", Outcomes: []string{"Yes", "No"}, Assets: []string{"1", "2"},
			Description: "Resolves to Yes if Quillco lists its shares before July 1, 2027.", End: time.Date(2027, 7, 1, 4, 0, 0, 0, time.UTC)},
		Kalshi: match.Kalshi{Ticker: "KXQ-27JUL", EventTitle: "Quillco IPO", Title: "Will Quillco IPO before July 2027?", YesSubTitle: "Before July 2027",
			Rules: "If Quillco lists before July 1, 2027, then the market resolves to Yes.", Close: time.Date(2027, 7, 1, 3, 59, 0, 0, time.UTC), Volume: "5120.00"},
	}
}

// madeUpSealed keeps one made-up series shut.
func madeUpSealed(t *testing.T) *match.SealedList {
	t.Helper()
	path := filepath.Join(t.TempDir(), "sealed.tsv")
	if err := os.WriteFile(path, []byte("series\tfrom\topens_when\tsource\nKXMADEUP15M\t2027-01-01T00:00:00Z\tits made-up day has come\tnobody\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	list, err := match.ReadSealed(path)
	if err != nil {
		t.Fatal(err)
	}
	return list
}

func standIn(t *testing.T, stop, text string, seen *string) *Judge {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		*seen = string(body)
		if r.URL.Path != "/v1/messages" || r.Header.Get("X-Api-Key") != "made-up-key" || r.Header.Get("Authorization") != "Bearer made-up-key" {
			t.Errorf("asked %s with the keys %q and %q", r.URL.Path, r.Header.Get("X-Api-Key"), r.Header.Get("Authorization"))
		}
		said, _ := json.Marshal(text)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"id":"msg_1","type":"message","role":"assistant","model":"stand-in","content":[{"type":"text","text":%s}],"stop_reason":%q,"stop_sequence":null,"usage":{"input_tokens":1,"output_tokens":1}}`, said, stop)
	}))
	t.Cleanup(server.Close)
	judge, err := New(Settings{Key: "made-up-key", Endpoint: server.URL, Model: "stand-in", Sealed: madeUpSealed(t)})
	if err != nil {
		t.Fatal(err)
	}
	return judge
}

func TestTheModelsAnswerBecomesAVerdict(t *testing.T) {
	var seen string
	judge := standIn(t, "end_turn", "```json\n"+`{"kind":"near","yes_outcome":0,"differs":"Polymarket counts a direct listing, Kalshi does not.","blocked":false}`+"\n```", &seen)
	verdict, err := judge.Judge(context.Background(), madePair())
	if err != nil {
		t.Fatal(err)
	}
	if verdict.Kind != "near" || verdict.YesOutcome != 0 || verdict.Blocked || verdict.By != "model:stand-in" || !strings.Contains(verdict.Differs, "direct listing") {
		t.Fatalf("%+v", verdict)
	}
	for _, want := range []string{"Will Quillco IPO before July 2027?", "lists its shares", "then the market resolves to Yes", "2027-07-01T03:59:00Z", `"effort":"medium"`, "stand-in"} {
		if !strings.Contains(seen, want) {
			t.Errorf("the request lacks %q", want)
		}
	}
	// Volume is no part of the question, and a price has no field at all.
	if strings.Contains(seen, "5120") {
		t.Error("the request holds the market's volume")
	}
}

func TestARefusalKeepsThePairOut(t *testing.T) {
	var seen string
	verdict, err := standIn(t, "refusal", "", &seen).Judge(context.Background(), madePair())
	if err != nil || !verdict.Blocked || verdict.Kind != "no" {
		t.Fatalf("%+v, error %v", verdict, err)
	}
}

func TestAnAnswerThatIsNotWhatWasAskedForIsAnError(t *testing.T) {
	for name, text := range map[string]string{
		"no JSON":             "They look the same to me.",
		"an unknown kind":     `{"kind":"probably","yes_outcome":0,"differs":"","blocked":false}`,
		"no outcome":          `{"kind":"same","differs":"","blocked":false}`,
		"near without a word": `{"kind":"near","yes_outcome":1,"differs":"","blocked":false}`,
		"an unknown field":    `{"kind":"same","yes_outcome":0,"differs":"","blocked":false,"confidence":0.9}`,
	} {
		var seen string
		if verdict, err := standIn(t, "end_turn", text, &seen).Judge(context.Background(), madePair()); err == nil {
			t.Errorf("%s gave %+v", name, verdict)
		}
	}
}

func TestWithoutAKeyThereIsNoJudge(t *testing.T) {
	if _, err := New(Settings{}); err == nil {
		t.Fatal("a judge without a key")
	}
}

// The title of a short window holds the level it has to beat. Of a series that is kept shut, no word leaves.
func TestNothingIsAskedAboutAMarketThatIsKeptShut(t *testing.T) {
	var seen string
	pair := madePair()
	pair.Kalshi.Ticker = "KXMADEUP15M-27JUL010359-59"
	if verdict, err := standIn(t, "end_turn", `{"kind":"same","yes_outcome":0,"differs":"","blocked":false}`, &seen).Judge(context.Background(), pair); err == nil || seen != "" {
		t.Fatalf("verdict %+v, error %v, sent %q", verdict, err, seen)
	}
	// Without a list nothing is asked about at all.
	pair = madePair()
	judge := standIn(t, "end_turn", `{"kind":"same","yes_outcome":0,"differs":"","blocked":false}`, &seen)
	judge.sealed = nil
	if verdict, err := judge.Judge(context.Background(), pair); err == nil || seen != "" {
		t.Fatalf("without a list: verdict %+v, error %v, sent %q", verdict, err, seen)
	}
}
