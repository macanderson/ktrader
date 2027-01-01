package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Without the list of the series that are kept shut neither command does anything: nothing is read, and no file
// or folder is made.
func TestWithoutTheListOfSeriesThatAreKeptShutNothingIsWritten(t *testing.T) {
	t.Setenv("MATCH_SEALED", "")
	empty := filepath.Join(t.TempDir(), "sealed.tsv")
	if err := os.WriteFile(empty, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for name, more := range map[string][]string{
		"no list":             nil,
		"a file not there":    {"-sealed", empty + ".missing"},
		"a list with no line": {"-sealed", empty},
	} {
		dir := filepath.Join(t.TempDir(), "out")
		// Files that are not there: a run that gets as far as the lists says so, and asks no venue.
		args := append([]string{"-dir", dir, "-poly-events", empty + ".poly", "-kalshi-events", empty + ".kalshi"}, more...)
		if err := run(context.Background(), args); err == nil || !strings.Contains(err.Error(), "kept shut") {
			t.Errorf("run with %s: %v", name, err)
		}
		if err := check(append([]string{"-dir", dir}, more...)); err == nil || !strings.Contains(err.Error(), "kept shut") {
			t.Errorf("check with %s: %v", name, err)
		}
		if _, err := os.Stat(dir); !os.IsNotExist(err) {
			t.Errorf("%s: the folder was made (%v)", name, err)
		}
	}
}
