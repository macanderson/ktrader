// `lake health`: one JSON object, for the server's sign of life (`terraform/live/lake/server/heartbeat.sh`).
//
//	ok             false: something below is wrong, and the program ends with 1
//	problems       what is wrong, in words
//	behindMinutes  how far the newest loaded file lies behind the newest raw file that the
//	               loader has listed, plus the age of that list: a loader that stands still
//	               falls behind by the clock
//	unknownFields  fields and message types that nobody expected, in the files of today and
//	               yesterday. They are in `extra` or `notes`: ../sql/README.md, "The alarm"
//
// It reads ClickHouse only, and no bucket. A disk without any table is well: 0 and 0.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"time"
)

type healthReport struct {
	OK            bool     `json:"ok"`
	Problems      []string `json:"problems"`
	BehindMinutes float64  `json:"behindMinutes"`
	UnknownFields uint64   `json:"unknownFields"`
}

func health(ctx context.Context, out io.Writer) error {
	report := healthReport{Problems: []string{}}
	set, err := readSettings()
	if err != nil {
		report.Problems = append(report.Problems, err.Error())
	} else {
		ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		db := &clickhouse{address: set.clickhouseURL, user: set.user, password: set.password, name: reads + "health"}
		report.read(ctx, db, time.Now())
	}
	report.OK = len(report.Problems) == 0
	said, _ := json.Marshal(report)
	fmt.Fprintln(out, string(said))
	if !report.OK {
		return unwell
	}
	return nil
}

func (r *healthReport) read(ctx context.Context, db *clickhouse, now time.Time) {
	var last []struct {
		At       int64    `json:"at_ms"`
		Raw      uint64   `json:"newest_raw_ns"`
		Loaded   uint64   `json:"newest_loaded_ns"`
		Unknown  uint64   `json:"unknown_fields"`
		Problems []string `json:"problems"`
	}
	err := db.rows(ctx, "", "SELECT at_ms, newest_raw_ns, newest_loaded_ns, unknown_fields, problems FROM lake_load.pass ORDER BY at_ms DESC LIMIT 1", &last)
	var no *refused
	switch {
	case unknownTable(err):
		// A disk that was made anew, or a loader that has never run: nothing is behind.
	case errors.As(err, &no):
		r.Problems = append(r.Problems, "ClickHouse answers, and not the loader's question: "+err.Error())
	case err != nil:
		r.Problems = append(r.Problems, "ClickHouse does not answer on "+db.address+": systemctl status clickhouse-server")
	case len(last) > 0:
		behind := float64(now.UnixMilli()-last[0].At) / 60_000
		if last[0].Raw > last[0].Loaded {
			behind += float64(last[0].Raw-last[0].Loaded) / float64(time.Minute)
		}
		r.BehindMinutes = math.Round(max(behind, 0)*10) / 10
		r.UnknownFields = last[0].Unknown
		r.Problems = append(r.Problems, last[0].Problems...)
	}
}
