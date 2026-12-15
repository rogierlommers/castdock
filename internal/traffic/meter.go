// Package traffic measures network volume: requests CastDock's clients send
// to the API and requests CastDock itself sends to the internet (feeds,
// previews, chapters, directory lookups). Samples are aggregated in memory
// into hourly buckets and flushed to a Store periodically, so no request pays
// for a database write.
//
// Categories are fixed labels chosen by the caller. URLs, hosts, paths and
// search terms are never recorded.
package traffic

import (
	"context"
	"errors"
	"log/slog"
	"sort"
	"sync"
	"time"
)

// Direction says who started a request.
type Direction string

const (
	// Client is a request from a CastDock client (web, iOS, CLI) to the API.
	Client Direction = "client"
	// Upstream is a request CastDock sends to the internet.
	Upstream Direction = "upstream"
)

// Retention is how long hourly buckets are kept.
const Retention = 31 * 24 * time.Hour

// FlushInterval is how often pending buckets are written to the store.
const FlushInterval = time.Minute

// Sample is one completed request. BytesIn counts body bytes that entered
// CastDock and BytesOut body bytes that left it, whatever the direction.
type Sample struct {
	Direction Direction
	Category  string
	Client    string
	Failed    bool
	BytesIn   int64
	BytesOut  int64
	Duration  time.Duration
	At        time.Time
}

// Bucket is the aggregate of one hour for one direction, category and client.
type Bucket struct {
	Hour           time.Time
	Direction      Direction
	Category       string
	Client         string
	Requests       int64
	Errors         int64
	BytesIn        int64
	BytesOut       int64
	DurationMillis int64
}

// Store persists hourly buckets. AddTrafficBuckets adds the counters of each
// bucket to any stored row with the same key.
type Store interface {
	AddTrafficBuckets(ctx context.Context, buckets []Bucket) error
	PruneTraffic(ctx context.Context, before time.Time) error
	TrafficBuckets(ctx context.Context, since time.Time) ([]Bucket, error)
}

// Recorder accepts samples.
type Recorder interface {
	Record(sample Sample)
}

type bucketKey struct {
	hour      int64
	direction Direction
	category  string
	client    string
}

// Meter aggregates samples and flushes them to its store. A Meter without a
// store keeps every bucket in memory, which tests and stores-less setups use.
type Meter struct {
	mu      sync.Mutex
	pending map[bucketKey]*Bucket
	flushMu sync.Mutex
	store   Store
	logger  *slog.Logger
	now     func() time.Time
	done    chan struct{}
}

// NewMeter returns a meter writing to store; store may be nil.
func NewMeter(store Store, logger *slog.Logger) *Meter {
	if logger == nil {
		logger = slog.New(slog.DiscardHandler)
	}
	return &Meter{pending: make(map[bucketKey]*Bucket), store: store, logger: logger, now: time.Now}
}

// Record adds a sample to its hourly bucket.
func (m *Meter) Record(sample Sample) {
	if m == nil {
		return
	}
	at := sample.At
	if at.IsZero() {
		at = m.now()
	}
	hour := at.UTC().Truncate(time.Hour)
	key := bucketKey{hour: hour.Unix(), direction: sample.Direction, category: sample.Category, client: sample.Client}
	m.mu.Lock()
	defer m.mu.Unlock()
	bucket := m.pending[key]
	if bucket == nil {
		bucket = &Bucket{Hour: hour, Direction: sample.Direction, Category: sample.Category, Client: sample.Client}
		m.pending[key] = bucket
	}
	bucket.Requests++
	if sample.Failed {
		bucket.Errors++
	}
	bucket.BytesIn += max(sample.BytesIn, 0)
	bucket.BytesOut += max(sample.BytesOut, 0)
	bucket.DurationMillis += max(sample.Duration.Milliseconds(), 0)
}

// Flush writes pending buckets to the store and prunes expired rows. On
// failure the buckets stay pending for the next flush.
func (m *Meter) Flush(ctx context.Context) error {
	if m == nil || m.store == nil {
		return nil
	}
	m.flushMu.Lock()
	defer m.flushMu.Unlock()
	m.mu.Lock()
	taken := m.pending
	m.pending = make(map[bucketKey]*Bucket)
	m.mu.Unlock()
	if len(taken) > 0 {
		buckets := make([]Bucket, 0, len(taken))
		for _, bucket := range taken {
			buckets = append(buckets, *bucket)
		}
		if err := m.store.AddTrafficBuckets(ctx, buckets); err != nil {
			m.restore(taken)
			return err
		}
	}
	return m.store.PruneTraffic(ctx, m.now().Add(-Retention))
}

func (m *Meter) restore(taken map[bucketKey]*Bucket) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for key, bucket := range taken {
		current := m.pending[key]
		if current == nil {
			m.pending[key] = bucket
			continue
		}
		current.Requests += bucket.Requests
		current.Errors += bucket.Errors
		current.BytesIn += bucket.BytesIn
		current.BytesOut += bucket.BytesOut
		current.DurationMillis += bucket.DurationMillis
	}
}

// Start flushes every FlushInterval until ctx ends, then flushes once more
// with a short deadline of its own. Wait blocks until that final flush ends.
func (m *Meter) Start(ctx context.Context) {
	m.done = make(chan struct{})
	go func() {
		defer close(m.done)
		ticker := time.NewTicker(FlushInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				finalCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				if err := m.Flush(finalCtx); err != nil {
					m.logger.Warn("traffic statistics flush failed", "error", err)
				}
				cancel()
				return
			case <-ticker.C:
				if err := m.Flush(ctx); err != nil && !errors.Is(err, context.Canceled) {
					m.logger.Warn("traffic statistics flush failed", "error", err)
				}
			}
		}
	}()
}

// Wait blocks until the goroutine Start began has flushed for the last time.
func (m *Meter) Wait() {
	if m != nil && m.done != nil {
		<-m.done
	}
}

func (m *Meter) buckets(ctx context.Context, since time.Time) ([]Bucket, error) {
	if m.store != nil {
		if err := m.Flush(ctx); err != nil {
			return nil, err
		}
		return m.store.TrafficBuckets(ctx, since)
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	buckets := make([]Bucket, 0, len(m.pending))
	for _, bucket := range m.pending {
		if !bucket.Hour.Before(since) {
			buckets = append(buckets, *bucket)
		}
	}
	sort.Slice(buckets, func(i, j int) bool { return buckets[i].Hour.Before(buckets[j].Hour) })
	return buckets, nil
}
