package traffic

import (
	"context"
	"errors"
	"sort"
	"time"
)

// Range is a report window.
type Range string

const (
	RangeDay   Range = "24h"
	RangeWeek  Range = "7d"
	RangeMonth Range = "30d"
)

// ErrInvalidRange reports a range other than 24h, 7d or 30d.
var ErrInvalidRange = errors.New("traffic range must be 24h, 7d or 30d")

// ParseRange accepts 24h, 7d and 30d; an empty value means 24h.
func ParseRange(value string) (Range, error) {
	switch Range(value) {
	case "", RangeDay:
		return RangeDay, nil
	case RangeWeek, RangeMonth:
		return Range(value), nil
	default:
		return "", ErrInvalidRange
	}
}

// layout returns the bucket size and count of a range. Buckets are aligned to
// UTC boundaries of their size.
func (r Range) layout() (time.Duration, int) {
	switch r {
	case RangeWeek:
		return 6 * time.Hour, 28
	case RangeMonth:
		return 24 * time.Hour, 30
	default:
		return time.Hour, 24
	}
}

// Totals sums counters.
type Totals struct {
	Requests       int64
	Errors         int64
	BytesIn        int64
	BytesOut       int64
	DurationMillis int64
}

func (t *Totals) add(bucket Bucket) {
	t.Requests += bucket.Requests
	t.Errors += bucket.Errors
	t.BytesIn += bucket.BytesIn
	t.BytesOut += bucket.BytesOut
	t.DurationMillis += bucket.DurationMillis
}

// Bytes is the volume in both directions.
func (t Totals) Bytes() int64 { return t.BytesIn + t.BytesOut }

// AverageMillis is the mean request duration, or 0 without requests.
func (t Totals) AverageMillis() int64 {
	if t.Requests == 0 {
		return 0
	}
	return t.DurationMillis / t.Requests
}

// Point is one bucket of the series: bytes moved by client and by upstream
// requests.
type Point struct {
	Start         time.Time
	ClientBytes   int64
	UpstreamBytes int64
}

// CategoryTotals is the volume of one category over the range.
type CategoryTotals struct {
	Direction Direction
	Category  string
	Totals
}

// ClientTotals is the volume of one client over the range.
type ClientTotals struct {
	Client string
	Totals
}

// Report summarizes a range.
type Report struct {
	Range      Range
	BucketSize time.Duration
	Since      time.Time
	Client     Totals
	Upstream   Totals
	Series     []Point
	Categories []CategoryTotals
	Clients    []ClientTotals
}

// Report flushes pending samples and summarizes the range ending now.
func (m *Meter) Report(ctx context.Context, r Range) (Report, error) {
	size, count := r.layout()
	end := m.now().UTC().Truncate(size).Add(size)
	since := end.Add(-time.Duration(count) * size)
	buckets, err := m.buckets(ctx, since)
	if err != nil {
		return Report{}, err
	}
	return summarize(r, size, count, since, buckets), nil
}

func summarize(r Range, size time.Duration, count int, since time.Time, buckets []Bucket) Report {
	report := Report{Range: r, BucketSize: size, Since: since, Series: make([]Point, count)}
	for index := range report.Series {
		report.Series[index].Start = since.Add(time.Duration(index) * size)
	}
	type categoryKey struct {
		direction Direction
		category  string
	}
	categories := map[categoryKey]*CategoryTotals{}
	clients := map[string]*ClientTotals{}
	for _, bucket := range buckets {
		index := int(bucket.Hour.Sub(since) / size)
		if bucket.Hour.Before(since) || index >= count {
			continue
		}
		key := categoryKey{bucket.Direction, bucket.Category}
		category := categories[key]
		if category == nil {
			category = &CategoryTotals{Direction: bucket.Direction, Category: bucket.Category}
			categories[key] = category
		}
		category.add(bucket)
		volume := bucket.BytesIn + bucket.BytesOut
		if bucket.Direction == Client {
			report.Client.add(bucket)
			report.Series[index].ClientBytes += volume
			entry := clients[bucket.Client]
			if entry == nil {
				entry = &ClientTotals{Client: bucket.Client}
				clients[bucket.Client] = entry
			}
			entry.add(bucket)
		} else {
			report.Upstream.add(bucket)
			report.Series[index].UpstreamBytes += volume
		}
	}
	report.Categories = make([]CategoryTotals, 0, len(categories))
	for _, category := range categories {
		report.Categories = append(report.Categories, *category)
	}
	sort.Slice(report.Categories, func(i, j int) bool {
		left, right := report.Categories[i], report.Categories[j]
		if left.Bytes() != right.Bytes() {
			return left.Bytes() > right.Bytes()
		}
		if left.Requests != right.Requests {
			return left.Requests > right.Requests
		}
		return left.Category < right.Category
	})
	report.Clients = make([]ClientTotals, 0, len(clients))
	for _, client := range clients {
		report.Clients = append(report.Clients, *client)
	}
	sort.Slice(report.Clients, func(i, j int) bool {
		left, right := report.Clients[i], report.Clients[j]
		if left.Bytes() != right.Bytes() {
			return left.Bytes() > right.Bytes()
		}
		return left.Client < right.Client
	})
	return report
}
