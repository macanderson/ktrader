package main

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

func TestAnObjectStaysByteForByte(t *testing.T) {
	for _, object := range []string{
		`{"ticker":"KXMADEUP-1","new_field":{"deep":[1,2.50,1e400,12345678901234567890]},"text":"caf\u00e9 \"quoted\" \\ \t","empty":null}`,
		`{ "ticker" : "KXMADEUP-2" ,"spaced" :  true }`,
		`{}`,
	} {
		got := line("market", "/markets", 1798718400000, json.RawMessage(object))
		want := `{"type":"market","from":"/markets","sent_ms":1798718400000,"msg":` + object + `}`
		if string(got) != want {
			t.Errorf("line is %s, want %s", got, want)
		}
		if !json.Valid(got) {
			t.Errorf("line is no JSON: %s", got)
		}
	}
}

// A line break would end the line. Only white space between tokens goes.
func TestALineBreakInsideAnObjectIsTakenOut(t *testing.T) {
	object := "{\n  \"ticker\": \"KXMADEUP-1\",\r\n  \"rules\": \"two\\nlines stay two\",\n  \"n\": 2.50\n}"
	got := line("market", "/markets", 0, json.RawMessage(object))
	if bytes.ContainsAny(got, "\n\r") {
		t.Fatalf("the line has a line break: %q", got)
	}
	if want := `"msg":{"ticker":"KXMADEUP-1","rules":"two\nlines stay two","n":2.50}}`; !strings.HasSuffix(string(got), want) {
		t.Fatalf("line is %s, want it to end with %s", got, want)
	}
}

func TestAPageIsCutIntoItsObjects(t *testing.T) {
	p, err := readPage([]byte(`{"cursor":"next","markets":[{"ticker":"A","x":1.0},{"ticker":"B"}],"other":3}`), "markets")
	if err != nil {
		t.Fatal(err)
	}
	if p.cursor != "next" || len(p.objects) != 2 || string(p.objects[0]) != `{"ticker":"A","x":1.0}` {
		t.Fatalf("got %+v", p)
	}
	for _, empty := range []string{`{"markets":null}`, `{"markets":[]}`, `{"cursor":""}`, `{"markets":[],"cursor":null}`} {
		if p, err := readPage([]byte(empty), "markets"); err != nil || len(p.objects) != 0 || p.cursor != "" {
			t.Errorf("%s: got %+v, %v", empty, p, err)
		}
	}
	for _, broken := range []string{`[]`, `{"markets":{"ticker":"A"}}`, `<html>`} {
		if _, err := readPage([]byte(broken), "markets"); err == nil {
			t.Errorf("%s was read as a page", broken)
		}
	}
}

// Every list has a stream, a state key of its own, and a page of the size that Kalshi allows.
func TestEveryListIsWhole(t *testing.T) {
	names := map[string]bool{}
	for _, l := range slices.Concat([]list{marketsByName, oldMarketsByName, liveList, nearMilestones}, wholeLists, changeLists, comboLists) {
		if names[l.name] {
			t.Errorf("two lists are called %s", l.name)
		}
		names[l.name] = true
		if streamOf[l.kind] == "" || l.path == "" || l.field == "" {
			t.Errorf("%s lacks a stream, a path or a field", l.name)
		}
	}
	for _, l := range slices.Concat(changeLists, comboLists) {
		if l.since == "" {
			t.Errorf("%s is a list of changes without a parameter", l.name)
		}
	}
	for _, l := range wholeLists {
		if l.since != "" {
			t.Errorf("%s is a whole list with %s", l.name, l.since)
		}
	}
}

func TestALineBreakInWhatStandsBesideAListIsTakenOut(t *testing.T) {
	got := string(besideLine(wholeLists[0], "", map[string]json.RawMessage{"new": json.RawMessage("{\n  \"n\": 2.50,\r\n  \"text\": \"two\\nlines\"\n}")}))
	if want := `"fields":{"new":{"n":2.50,"text":"two\nlines"}}}`; strings.ContainsAny(got, "\n\r") || !strings.HasSuffix(got, want) {
		t.Fatalf("line is %q, want it in one piece, ending with %s", got, want)
	}
}
