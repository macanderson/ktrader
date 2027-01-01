package match

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Every series in these tests is made up. The real list stands in no file of this repository.
const madeUpList = "# A made-up list.\n" + sealedHead + "\n" +
	"KXMADEUP15M\t2027-01-01T00:00:00Z\tits made-up day has come\tnobody\n" +
	"KXSHUT*\t2027-01-01T00:00:00Z\tits made-up day has come\tnobody\n"

func writeList(t *testing.T, text string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "sealed.tsv")
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		t.Fatal(err)
	}
	return path
}

// madeUpSealed is the made-up list as read from its file.
func madeUpSealed(t *testing.T) *SealedList {
	t.Helper()
	list, err := ReadSealed(writeList(t, madeUpList))
	if err != nil {
		t.Fatal(err)
	}
	return list
}

func TestTheListOfSeriesThatAreKeptShutIsReadFromItsFile(t *testing.T) {
	list := madeUpSealed(t)
	for _, ticker := range []string{"KXMADEUP15M-27JAN021530-30", "KXMADEUP15M", "KXSHUT-1", "KXSHUTD-27JAN0217-T20999.99"} {
		if !list.Has(ticker) {
			t.Errorf("%s is kept shut", ticker)
		}
	}
	for _, ticker := range []string{"KXMADEUP15MX-1", "KXMADEUP-15M", "MADEUP15M-1", "KXOPEN15M-1", "KXSHU-T"} {
		if list.Has(ticker) {
			t.Errorf("%s is not kept shut", ticker)
		}
	}
}

// No list is never "nothing is kept shut".
func TestWithoutAListNothingRuns(t *testing.T) {
	for _, list := range []*SealedList{nil, {}} {
		if !list.Has("KXOPEN15M-1") {
			t.Error("without a list every market is kept shut")
		}
		polys, kalshis := ipoPair()
		if result, err := Run(context.Background(), Input{Polys: polys, Kalshis: kalshis, Sealed: list, Judge: failIfAsked{t}}); err == nil || len(result.Rows)+len(result.Waiting) != 0 {
			t.Errorf("a run without a list: %d rows, %d wait, error %v", len(result.Rows), len(result.Waiting), err)
		}
	}
	line := "KXMADEUP15M\t2027-01-01T00:00:00Z\twhen\twho\n"
	for name, text := range map[string]string{
		"an empty file":             "",
		"only comments":             "# nothing\n",
		"no line under the head":    sealedHead + "\n",
		"no head":                   line + strings.Replace(line, "15M", "5M", 1),
		"a line with one column":    sealedHead + "\n" + line + "KXMADEUP5M\n",
		"spaces instead of tabs":    sealedHead + "\n" + strings.ReplaceAll(line, "\t", " "),
		"a line without a series":   sealedHead + "\n" + line + strings.Replace(line, "KXMADEUP15M", "", 1),
		"a star for every series":   sealedHead + "\n" + strings.Replace(line, "KXMADEUP15M", "*", 1),
		"a series in small letters": sealedHead + "\n" + strings.Replace(line, "KXMADEUP15M", "kxmadeup15m", 1),
		"a star in the middle":      sealedHead + "\n" + strings.Replace(line, "KXMADEUP15M", "KXMADE*15M", 1),
		"no moment":                 sealedHead + "\n" + strings.Replace(line, "2027-01-01T00:00:00Z", "soon", 1),
	} {
		list, err := ReadSealed(writeList(t, text))
		if err == nil || list != nil {
			t.Errorf("%s was read as a list", name)
			continue
		}
		// An error is printed, and a line of the list may stand in no log.
		if strings.Contains(strings.ToUpper(err.Error()), "MADEUP") {
			t.Errorf("%s: the error holds a line of the list: %v", name, err)
		}
	}
	if _, err := ReadSealed(""); err == nil || !strings.Contains(err.Error(), "-sealed") {
		t.Errorf("no path: %v", err)
	}
	if _, err := ReadSealed(filepath.Join(t.TempDir(), "missing.tsv")); err == nil {
		t.Error("a file that is not there was read as a list")
	}
}
