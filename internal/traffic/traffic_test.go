package traffic

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

type memoryStore struct {
	mu      sync.Mutex
	rows    map[bucketKey]Bucket
	fail    bool
	pruned  time.Time
	flushes int
}

func newMemoryStore() *memoryStore { return &memoryStore{rows: map[bucketKey]Bucket{}} }

func (s *memoryStore) AddTrafficBuckets(_ context.Context, buckets []Bucket) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.fail {
		return errors.New("disk full")
	}
	s.flushes++
	for _, bucket := range buckets {
		key := bucketKey{bucket.Hour.Unix(), bucket.Direction, bucket.Category, bucket.Client}
		row := s.rows[key]
		row.Hour, row.Direction, row.Category, row.Client = bucket.Hour, bucket.Direction, bucket.Category, bucket.Client
		row.Requests += bucket.Requests
		row.Errors += bucket.Errors
		row.BytesIn += bucket.BytesIn
		row.BytesOut += bucket.BytesOut
		row.DurationMillis += bucket.DurationMillis
		s.rows[key] = row
	}
	return nil
}

func (s *memoryStore) PruneTraffic(_ context.Context, before time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruned = before
	for key, row := range s.rows {
		if row.Hour.Before(before) {
			delete(s.rows, key)
		}
	}
	return nil
}

func (s *memoryStore) TrafficBuckets(_ context.Context, since time.Time) ([]Bucket, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	var buckets []Bucket
	for _, row := range s.rows {
		if !row.Hour.Before(since) {
			buckets = append(buckets, row)
		}
	}
	return buckets, nil
}

func TestMeterAggregatesHourlyAndReports(t *testing.T) {
	store := newMemoryStore()
	meter := NewMeter(store, nil)
	now := time.Date(2026, 12, 15, 10, 30, 0, 0, time.UTC)
	meter.now = func() time.Time { return now }

	meter.Record(Sample{Direction: Client, Category: "Home synchronized", Client: "ios", BytesIn: 0, BytesOut: 1000, Duration: 20 * time.Millisecond, At: now.Add(-10 * time.Minute)})
	meter.Record(Sample{Direction: Client, Category: "Home synchronized", Client: "ios", BytesOut: 500, Duration: 40 * time.Millisecond, At: now})
	meter.Record(Sample{Direction: Client, Category: "Playback timestamp saved", Client: "web", Failed: true, BytesIn: 100, BytesOut: 50, At: now.Add(-2 * time.Hour)})
	meter.Record(Sample{Direction: Upstream, Category: "Feed refresh", BytesIn: 5000, At: now.Add(-3 * time.Hour)})
	meter.Record(Sample{Direction: Upstream, Category: "Feed refresh", BytesIn: 9999, At: now.Add(-30 * time.Hour)})

	report, err := meter.Report(context.Background(), RangeDay)
	if err != nil {
		t.Fatalf("Report() error = %v", err)
	}
	if store.flushes != 1 || !store.pruned.Equal(now.Add(-Retention)) {
		t.Fatalf("flushes=%d pruned=%v", store.flushes, store.pruned)
	}
	if len(report.Series) != 24 || !report.Since.Equal(time.Date(2026, 12, 14, 11, 0, 0, 0, time.UTC)) {
		t.Fatalf("series=%d since=%v", len(report.Series), report.Since)
	}
	if last := report.Series[23]; !last.Start.Equal(time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)) || last.ClientBytes != 1500 {
		t.Fatalf("last point = %+v", last)
	}
	if report.Series[20].UpstreamBytes != 5000 || report.Series[21].ClientBytes != 150 {
		t.Fatalf("series = %+v", report.Series)
	}
	if report.Client.Requests != 3 || report.Client.Errors != 1 || report.Client.Bytes() != 1650 || report.Upstream.BytesIn != 5000 {
		t.Fatalf("client=%+v upstream=%+v", report.Client, report.Upstream)
	}
	if len(report.Categories) != 3 || report.Categories[0].Category != "Feed refresh" || report.Categories[1].Category != "Home synchronized" || report.Categories[1].AverageMillis() != 30 {
		t.Fatalf("categories = %+v", report.Categories)
	}
	if len(report.Clients) != 2 || report.Clients[0].Client != "ios" {
		t.Fatalf("clients = %+v", report.Clients)
	}

	week, err := meter.Report(context.Background(), RangeWeek)
	if err != nil || len(week.Series) != 28 || week.BucketSize != 6*time.Hour || week.Upstream.BytesIn != 14999 {
		t.Fatalf("week = %+v, %v", week, err)
	}
	month, err := meter.Report(context.Background(), RangeMonth)
	if err != nil || len(month.Series) != 30 || !month.Series[29].Start.Equal(time.Date(2026, 12, 15, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("month = %+v, %v", month.Series, err)
	}
}

func TestMeterKeepsPendingBucketsWhenFlushFails(t *testing.T) {
	store := newMemoryStore()
	store.fail = true
	meter := NewMeter(store, nil)
	meter.Record(Sample{Direction: Client, Category: "Home synchronized", BytesOut: 10})
	if err := meter.Flush(context.Background()); err == nil {
		t.Fatal("Flush() error = nil")
	}
	meter.Record(Sample{Direction: Client, Category: "Home synchronized", BytesOut: 5})
	store.fail = false
	if err := meter.Flush(context.Background()); err != nil {
		t.Fatalf("Flush() error = %v", err)
	}
	buckets, _ := store.TrafficBuckets(context.Background(), time.Time{})
	if len(buckets) != 1 || buckets[0].Requests != 2 || buckets[0].BytesOut != 15 {
		t.Fatalf("buckets = %+v", buckets)
	}
}

func TestMeterWithoutStoreReportsFromMemory(t *testing.T) {
	meter := NewMeter(nil, nil)
	meter.Record(Sample{Direction: Upstream, Category: "Directory lookup", BytesIn: 42})
	report, err := meter.Report(context.Background(), RangeDay)
	if err != nil || report.Upstream.BytesIn != 42 {
		t.Fatalf("report = %+v, %v", report, err)
	}
}

func TestMeterStartFlushesOnStop(t *testing.T) {
	store := newMemoryStore()
	meter := NewMeter(store, nil)
	ctx, cancel := context.WithCancel(context.Background())
	meter.Start(ctx)
	meter.Record(Sample{Direction: Client, Category: "Home synchronized", BytesOut: 1})
	cancel()
	meter.Wait()
	if buckets, _ := store.TrafficBuckets(context.Background(), time.Time{}); len(buckets) != 1 {
		t.Fatalf("buckets after stop = %+v", buckets)
	}
}

func TestParseRange(t *testing.T) {
	for value, want := range map[string]Range{"": RangeDay, "24h": RangeDay, "7d": RangeWeek, "30d": RangeMonth} {
		if got, err := ParseRange(value); err != nil || got != want {
			t.Errorf("ParseRange(%q) = %q, %v", value, got, err)
		}
	}
	if _, err := ParseRange("1y"); !errors.Is(err, ErrInvalidRange) {
		t.Fatalf("ParseRange(1y) error = %v", err)
	}
}

func TestTransportCountsBytesActuallyRead(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.URL.Path == "/missing" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(strings.Repeat("x", 10000) + string(body)))
	}))
	defer upstream.Close()
	meter := NewMeter(nil, nil)
	client := &http.Client{Transport: NewTransport(meter, "Chapters and ID3", nil)}

	response, err := client.Get(upstream.URL + "/full")
	if err != nil {
		t.Fatalf("Get() error = %v", err)
	}
	_, _ = io.Copy(io.Discard, response.Body)
	response.Body.Close()

	response, err = client.Get(upstream.URL + "/partial")
	if err != nil {
		t.Fatalf("Get() error = %v", err)
	}
	_, _ = io.ReadFull(response.Body, make([]byte, 100))
	response.Body.Close()

	response, err = client.Post(upstream.URL+"/missing", "text/plain", strings.NewReader("hello"))
	if err != nil {
		t.Fatalf("Post() error = %v", err)
	}
	response.Body.Close()

	if _, err := client.Get("http://127.0.0.1:1/unreachable"); err == nil {
		t.Fatal("unreachable Get() error = nil")
	}

	report, err := meter.Report(context.Background(), RangeDay)
	if err != nil {
		t.Fatalf("Report() error = %v", err)
	}
	if len(report.Categories) != 1 {
		t.Fatalf("categories = %+v", report.Categories)
	}
	got := report.Categories[0]
	if got.Direction != Upstream || got.Requests != 4 || got.Errors != 2 || got.BytesOut != 5 || got.BytesIn < 10100 || got.BytesIn > 10200 {
		t.Fatalf("totals = %+v", got)
	}
}
