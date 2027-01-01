package main

import (
	"bytes"
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// A loader that runs refuses a second loader and a rebuild, and nothing that only reads.
func TestASecondLoaderAndARebuildBesideALoaderAreRefused(t *testing.T) {
	w := newWorld(t)
	w.first()
	w.settingsOf(t)
	t.Setenv("LAKE_LOCK", filepath.Join(t.TempDir(), "lock"))
	ctx, stop := context.WithCancel(context.Background())
	ended := make(chan error, 1)
	go func() { ended <- command(ctx, []string{"load"}, &bytes.Buffer{}) }()
	defer stop()
	// The first loader has the lock as soon as it has made a table.
	for waited := time.Duration(0); ; waited += 50 * time.Millisecond {
		if _, err := w.boss().ask(context.Background(), "", "SELECT 1 FROM lake_load.pass LIMIT 1", nil); err == nil {
			break
		}
		if waited > time.Minute {
			t.Fatal("the first loader did nothing for a minute")
		}
		time.Sleep(50 * time.Millisecond)
	}
	for _, args := range []string{"load", "rebuild"} {
		code, said := exit(context.Background(), command(context.Background(), []string{args}, &bytes.Buffer{}))
		if code != 75 || !strings.Contains(said, "another `lake load` or `lake rebuild` runs") {
			t.Errorf("`lake %s` beside a loader ended with %d and %q, wanted 75 and why", args, code, said)
		}
	}
	var out bytes.Buffer
	if code, _ := exit(context.Background(), command(context.Background(), []string{"health"}, &out)); code == 75 {
		t.Errorf("`lake health` only reads and was refused: %s", out.String())
	}
	stop()
	<-ended
	// The lock went with the loader.
	if err := command(context.Background(), []string{"rebuild"}, &bytes.Buffer{}); err != nil {
		t.Errorf("after the loader has ended a rebuild has to run: %v", err)
	}
}
