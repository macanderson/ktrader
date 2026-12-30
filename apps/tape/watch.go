// What counts as recording, and the sign of life that says so once a minute. The alarm in
// terraform/live/platform/alarms.tf rings when the sign is 0 or missing, so a machine that
// is gone rings too.
package main

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/cloudwatch"
	"github.com/aws/aws-sdk-go-v2/service/cloudwatch/types"
)

const (
	// A new process gets this long to connect, list the markets and subscribe.
	settling = 5 * time.Minute
	// These streams never rest this long while Kalshi trades.
	longestQuiet = 3 * time.Minute
	// A file is closed every five minutes, so this is three that did not arrive.
	longestUnsent = 15 * time.Minute
	// The share of the listed markets that must have a book, in percent.
	leastBooks = 90

	metricNamespace = "ktrader/tape"
	metricName      = "Recording"
)

// stalls names what a connected recorder can still fail at. `sent` is when the bucket last
// took a file, or zero.
func stalls(now, started, sent time.Time, h health) (problems []string) {
	if now.Sub(started) < settling {
		return nil
	}
	for _, l := range h.Lines {
		busy := l.Name == "trades" || l.Name == "ticker" || strings.HasPrefix(l.Name, "books-")
		if quiet := time.Duration(l.QuietMs) * time.Millisecond; busy && quiet > longestQuiet {
			problems = append(problems, fmt.Sprintf("%s has had nothing for %s", l.Name, quiet.Round(time.Second)))
		}
	}
	switch {
	case h.Wanted == 0:
		problems = append(problems, "no market is listed")
	case h.Markets*100 < h.Wanted*leastBooks:
		problems = append(problems, fmt.Sprintf("only %d of %d markets have a book", h.Markets, h.Wanted))
	}
	if sent.Before(started) {
		sent = started
	}
	if age := now.Sub(sent); h.Waiting > 0 && age > longestUnsent {
		problems = append(problems, fmt.Sprintf("no file has reached the bucket for %s", age.Round(time.Minute)))
	}
	return problems
}

type metrics interface {
	PutMetricData(context.Context, *cloudwatch.PutMetricDataInput, ...func(*cloudwatch.Options)) (*cloudwatch.PutMetricDataOutput, error)
}

// beat says whether this node is recording now.
func beat(ctx context.Context, to metrics, node string, recording bool) error {
	value := 0.0
	if recording {
		value = 1
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	_, err := to.PutMetricData(ctx, &cloudwatch.PutMetricDataInput{
		Namespace: aws.String(metricNamespace),
		MetricData: []types.MetricDatum{{
			MetricName: aws.String(metricName), Value: aws.Float64(value), Unit: types.StandardUnitCount,
			Dimensions: []types.Dimension{{Name: aws.String("Node"), Value: aws.String(node)}},
		}},
	})
	return err
}
