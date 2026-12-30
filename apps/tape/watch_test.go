package main

import (
	"context"
	"slices"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/service/cloudwatch"
)

func TestWhatStopsARecorderThatIsConnected(t *testing.T) {
	started := time.Unix(1_800_000_000, 0)
	now := started.Add(time.Hour)
	well := func() health {
		return health{Markets: 95, Wanted: 100, Lines: []lineReport{
			{Name: "books-00", QuietMs: 1000}, {Name: "trades"}, {Name: "ticker"},
			// These rest for long stretches.
			{Name: "life", QuietMs: 3_600_000}, {Name: "pyth", QuietMs: 3_600_000},
		}}
	}
	if got := stalls(now, started, now.Add(-time.Minute), well()); got != nil {
		t.Fatalf("rings for a recorder that is well: %v", got)
	}
	for name, step := range map[string]struct {
		change func(*health)
		sent   time.Duration // before now
		want   string
	}{
		"a stream that fell silent": {func(h *health) { h.Lines[0].QuietMs = 240_000 }, 0,
			"books-00 has had nothing for 4m0s"},
		"no list":       {func(h *health) { h.Markets, h.Wanted = 0, 0 }, 0, "no market is listed"},
		"missing books": {func(h *health) { h.Markets = 89 }, 0, "only 89 of 100 markets have a book"},
		"a bucket that takes nothing": {func(h *health) { h.Waiting = 40 }, 20 * time.Minute,
			"no file has reached the bucket for 20m0s"},
	} {
		h := well()
		step.change(&h)
		if got := stalls(now, started, now.Add(-step.sent), h); !slices.Equal(got, []string{step.want}) {
			t.Errorf("%s: %v, want %q", name, got, step.want)
		}
		if got := stalls(started.Add(time.Minute), started, time.Time{}, h); got != nil {
			t.Errorf("%s: rings while the process is still starting: %v", name, got)
		}
	}
	h := well()
	h.Waiting = 40
	if got := stalls(now, started, time.Time{}, h); len(got) != 1 {
		t.Errorf("a bucket that never took a file: %v", got)
	}
}

type heardMetrics []*cloudwatch.PutMetricDataInput

func (h *heardMetrics) PutMetricData(_ context.Context, in *cloudwatch.PutMetricDataInput,
	_ ...func(*cloudwatch.Options)) (*cloudwatch.PutMetricDataOutput, error) {
	*h = append(*h, in)
	return &cloudwatch.PutMetricDataOutput{}, nil
}

func TestTheSignOfLife(t *testing.T) {
	var sent heardMetrics
	for _, recording := range []bool{true, false} {
		if err := beat(context.Background(), &sent, "a", recording); err != nil {
			t.Fatal(err)
		}
	}
	for i, want := range []float64{1, 0} {
		in := sent[i]
		d := in.MetricData[0]
		if *in.Namespace != "ktrader/tape" || *d.MetricName != "Recording" || *d.Value != want ||
			*d.Dimensions[0].Name != "Node" || *d.Dimensions[0].Value != "a" {
			t.Fatalf("beat %d: %s %s %v %v", i, *in.Namespace, *d.MetricName, *d.Value, d.Dimensions)
		}
	}
}

func TestHealthSaysWhatStopped(t *testing.T) {
	h := look(settings{dir: t.TempDir()}, time.Now().Add(-time.Hour), []*line{newLine("trades", credentials{})}, &store{})
	for _, want := range []string{"trades has had nothing for 1h0m0s", "no market is listed"} {
		if !slices.Contains(h.Problems, want) {
			t.Errorf("health %v, want %q", h.Problems, want)
		}
	}
}
