// What has been asked so far, in one file beside the segments. Without it a start asks for
// everything again: nothing is lost, the same rows come twice.
package main

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"
)

const stateFile = "state.json"

// progress of one list. Times are seconds since 1970.
type progress struct {
	// Where the whole pass that is under way goes on, and when it began.
	Cursor string `json:"cursor,omitempty"`
	Began  int64  `json:"began,omitempty"`
	// When the last whole pass that ended had begun. 0: none has ended.
	Whole int64 `json:"whole,omitempty"`
	// Everything that changed before this moment has been asked for.
	Since int64 `json:"since,omitempty"`
	// A whole list that failed: how often in a row, since when, and when it is tried next.
	// All 0 after a try that ended well.
	Failures int   `json:"failures,omitempty"`
	Failing  int64 `json:"failing,omitempty"`
	Retry    int64 `json:"retry,omitempty"`
}

// fail counts a try that failed at `now`, and says when the next one may come (`wholeWait`).
func (p *progress) fail(now int64) {
	if p.Failures++; p.Failing == 0 {
		p.Failing = now
	}
	p.Retry = now + int64(wholeWait(p.Failures)/time.Second)
}

type state struct {
	path string

	mu sync.Mutex
	// When this recorder first ran. Lists of changes start here.
	First int64                `json:"first"`
	Lists map[string]*progress `json:"lists"`
}

func readState(dir string) (*state, error) {
	s := &state{path: filepath.Join(dir, stateFile), Lists: map[string]*progress{}}
	data, err := os.ReadFile(s.path)
	if errors.Is(err, fs.ErrNotExist) {
		return s, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(data, s); err != nil {
		return nil, err
	}
	if s.Lists == nil {
		s.Lists = map[string]*progress{}
	}
	return s, nil
}

// read gives a copy of one list's progress.
func (s *state) read(list string) progress {
	s.mu.Lock()
	defer s.mu.Unlock()
	if p := s.Lists[list]; p != nil {
		return *p
	}
	return progress{}
}

// change alters one list's progress and returns when the disk has it.
func (s *state) change(list string, alter func(*progress)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	p := s.Lists[list]
	if p == nil {
		p = &progress{}
		s.Lists[list] = p
	}
	alter(p)
	return s.save()
}

// begin sets the first start once.
func (s *state) begin(now int64) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.First != 0 {
		return nil
	}
	s.First = now
	return s.save()
}

// save swaps the file whole: a crash leaves the old one or the new one.
func (s *state) save() error {
	data, err := json.Marshal(s)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	next := s.path + ".next"
	file, err := os.OpenFile(next, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if _, err = file.Write(data); err == nil {
		err = file.Sync()
	}
	if closing := file.Close(); err == nil {
		err = closing
	}
	if err != nil {
		return err
	}
	return os.Rename(next, s.path)
}

func (s *state) first() int64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.First
}
