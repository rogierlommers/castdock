package storage

import (
	"context"
	"fmt"
	"time"

	"github.com/rlommers/castdock/internal/traffic"
)

// AddTrafficBuckets adds each bucket's counters to the stored hour, in one
// transaction.
func (s *Store) AddTrafficBuckets(ctx context.Context, buckets []traffic.Bucket) error {
	if len(buckets) == 0 {
		return nil
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin traffic write: %w", err)
	}
	defer tx.Rollback()
	statement, err := tx.PrepareContext(ctx, `
		INSERT INTO traffic_hourly (hour, direction, category, client, requests, errors, bytes_in, bytes_out, duration_ms)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT (hour, direction, category, client) DO UPDATE SET
			requests = requests + excluded.requests,
			errors = errors + excluded.errors,
			bytes_in = bytes_in + excluded.bytes_in,
			bytes_out = bytes_out + excluded.bytes_out,
			duration_ms = duration_ms + excluded.duration_ms`)
	if err != nil {
		return fmt.Errorf("prepare traffic write: %w", err)
	}
	defer statement.Close()
	for _, bucket := range buckets {
		if _, err := statement.ExecContext(ctx,
			formatTime(bucket.Hour.Truncate(time.Hour)), string(bucket.Direction), bucket.Category, bucket.Client,
			bucket.Requests, bucket.Errors, bucket.BytesIn, bucket.BytesOut, bucket.DurationMillis,
		); err != nil {
			return fmt.Errorf("write traffic bucket: %w", err)
		}
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit traffic write: %w", err)
	}
	return nil
}

// PruneTraffic deletes hours that started before the cutoff.
func (s *Store) PruneTraffic(ctx context.Context, before time.Time) error {
	if _, err := s.db.ExecContext(ctx, `DELETE FROM traffic_hourly WHERE hour < ?`, formatTime(before.Truncate(time.Hour))); err != nil {
		return fmt.Errorf("prune traffic: %w", err)
	}
	return nil
}

// TrafficBuckets returns stored hours starting at or after since, oldest first.
func (s *Store) TrafficBuckets(ctx context.Context, since time.Time) ([]traffic.Bucket, error) {
	rows, err := s.db.QueryContext(ctx, `
		SELECT hour, direction, category, client, requests, errors, bytes_in, bytes_out, duration_ms
		FROM traffic_hourly
		WHERE hour >= ?
		ORDER BY hour`, formatTime(since))
	if err != nil {
		return nil, fmt.Errorf("load traffic: %w", err)
	}
	defer rows.Close()
	var buckets []traffic.Bucket
	for rows.Next() {
		var bucket traffic.Bucket
		var hour, direction string
		if err := rows.Scan(&hour, &direction, &bucket.Category, &bucket.Client,
			&bucket.Requests, &bucket.Errors, &bucket.BytesIn, &bucket.BytesOut, &bucket.DurationMillis); err != nil {
			return nil, fmt.Errorf("scan traffic: %w", err)
		}
		bucket.Hour = parseTime(hour)
		bucket.Direction = traffic.Direction(direction)
		buckets = append(buckets, bucket)
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("read traffic: %w", err)
	}
	return buckets, nil
}
