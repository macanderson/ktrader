// One program at a time writes the lake: `lake load` or `lake rebuild`. A second loader would end
// the first one's statements (`endLeftovers` in load.go), and a loader beside a rebuild takes files
// for loaded whose tables are still empty (rebuild.go). So each holds a lock on one file of the
// machine for as long as it runs. The system lets go of it when the program ends, however it ends.
package main

import (
	"errors"
	"fmt"
	"os"
	"syscall"
)

// What ends a second program with 75, sysexits' EX_TEMPFAIL: later it may run.
type busy struct{ said string }

func (b busy) Error() string { return b.said }

// onlyOne takes the lock, or says that another program has it. Opened for reading, because that is
// enough for a lock and the file may belong to another user: root or ktrader-lake, who came first.
func onlyOne(path string) (release func(), err error) {
	file, err := os.OpenFile(path, os.O_RDONLY|os.O_CREATE, 0o644)
	if err != nil {
		return nil, wrongSetting{fmt.Sprintf("LAKE_LOCK names a file that cannot be opened: %v", err)}
	}
	if err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		file.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, busy{"another `lake load` or `lake rebuild` runs on this machine, and two would spoil each other's work. On the server `sudo lake rebuild` stops the loader first"}
		}
		return nil, fmt.Errorf("the lock %s: %w", path, err)
	}
	return func() { file.Close() }, nil
}
