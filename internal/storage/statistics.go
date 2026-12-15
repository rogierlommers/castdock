package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
)

const (
	staleFeedAge    = 90 * 24 * time.Hour
	recentEpisodes  = 30 * 24 * time.Hour
	topFormatsLimit = 5
)

// loadDetailedStatistics fills the listening, trivia, chapter and format
// statistics.
func (s *Store) loadDetailedStatistics(ctx context.Context, statistics *podcast.LibraryStatistics, now time.Time) error {
	listening := &statistics.Listening
	if err := s.db.QueryRowContext(ctx, `
		SELECT
			COALESCE(SUM(CASE
				WHEN p.completed = 1 THEN CASE WHEN p.duration_seconds > 0 THEN p.duration_seconds ELSE e.duration_seconds END
				ELSE COALESCE(p.position_seconds, 0) END), 0),
			COALESCE(SUM(e.duration_seconds), 0),
			COALESCE(SUM(CASE WHEN e.state = 'inbox' AND COALESCE(p.completed, 0) = 0
				THEN MAX(e.duration_seconds - COALESCE(p.position_seconds, 0), 0) ELSE 0 END), 0),
			COALESCE(SUM(CASE WHEN e.state = 'queued' AND COALESCE(p.completed, 0) = 0
				THEN MAX(e.duration_seconds - COALESCE(p.position_seconds, 0), 0) ELSE 0 END), 0),
			COALESCE(AVG(CASE WHEN e.duration_seconds > 0 THEN e.duration_seconds END), 0)
		FROM episodes e
		LEFT JOIN playback p ON p.episode_id = e.id`).Scan(
		&listening.ListenedSeconds, &listening.LibrarySeconds,
		&listening.InboxRemainingSeconds, &listening.QueueRemainingSeconds, &listening.AverageEpisodeSeconds,
	); err != nil {
		return fmt.Errorf("load listening statistics: %w", err)
	}

	var err error
	if listening.LongestEpisode, err = s.episodeHighlight(ctx, `e.duration_seconds > 0`, `e.duration_seconds DESC, e.id`); err != nil {
		return err
	}
	trivia := &statistics.Trivia
	if trivia.OldestEpisode, err = s.episodeHighlight(ctx, `e.published_at IS NOT NULL`, `e.published_at ASC, e.id`); err != nil {
		return err
	}
	if trivia.NewestEpisode, err = s.episodeHighlight(ctx, `e.published_at IS NOT NULL`, `e.published_at DESC, e.id`); err != nil {
		return err
	}

	var busiest podcast.FeedHighlight
	err = s.db.QueryRowContext(ctx, `
		SELECT f.id, f.title, COUNT(e.id) AS episode_count
		FROM feeds f JOIN episodes e ON e.feed_id = f.id
		GROUP BY f.id
		ORDER BY episode_count DESC, f.title, f.id
		LIMIT 1`).Scan(&busiest.FeedID, &busiest.Title, &busiest.EpisodeCount)
	switch {
	case errors.Is(err, sql.ErrNoRows):
	case err != nil:
		return fmt.Errorf("load busiest feed: %w", err)
	default:
		trivia.BusiestFeed = &busiest
	}

	if err := s.db.QueryRowContext(ctx, `
		SELECT
			(SELECT COUNT(*) FROM episodes WHERE published_at >= ?),
			(SELECT COUNT(*) FROM feeds f WHERE NOT EXISTS (
				SELECT 1 FROM episodes e WHERE e.feed_id = f.id AND e.published_at >= ?)),
			(SELECT COUNT(*) FROM feeds WHERE last_error <> '')`,
		formatTime(now.Add(-recentEpisodes)), formatTime(now.Add(-staleFeedAge)),
	).Scan(&trivia.EpisodesLast30Days, &trivia.StaleFeedCount, &trivia.FailingFeedCount); err != nil {
		return fmt.Errorf("load library trivia: %w", err)
	}
	if statistics.FeedCount > 0 {
		trivia.AverageEpisodesPerFeed = float64(statistics.EpisodeCount) / float64(statistics.FeedCount)
	}

	statistics.ChapterSources = map[podcast.ChapterSource]int{}
	statistics.ChapterStatuses = map[string]int{}
	rows, err := s.db.QueryContext(ctx, `
		SELECT chapters_status, chapters_source, COUNT(*) FROM episodes GROUP BY chapters_status, chapters_source`)
	if err != nil {
		return fmt.Errorf("load chapter statistics: %w", err)
	}
	for rows.Next() {
		var status, source string
		var count int
		if err := rows.Scan(&status, &source, &count); err != nil {
			rows.Close()
			return fmt.Errorf("scan chapter statistics: %w", err)
		}
		statistics.ChapterStatuses[status] += count
		if status == "fetched" && source != "" {
			statistics.ChapterSources[podcast.ChapterSource(source)] += count
		}
	}
	if err := rows.Close(); err != nil {
		return fmt.Errorf("close chapter statistics: %w", err)
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("read chapter statistics: %w", err)
	}

	rows, err = s.db.QueryContext(ctx, `
		SELECT CASE WHEN TRIM(enclosure_type) = '' THEN 'unknown' ELSE LOWER(TRIM(enclosure_type)) END AS kind, COUNT(*) AS total
		FROM episodes
		GROUP BY kind
		ORDER BY total DESC, kind`)
	if err != nil {
		return fmt.Errorf("load format statistics: %w", err)
	}
	defer rows.Close()
	statistics.Formats = []podcast.FormatCount{}
	other := 0
	for rows.Next() {
		var format podcast.FormatCount
		if err := rows.Scan(&format.Type, &format.Count); err != nil {
			return fmt.Errorf("scan format statistics: %w", err)
		}
		if len(statistics.Formats) < topFormatsLimit {
			statistics.Formats = append(statistics.Formats, format)
		} else {
			other += format.Count
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("read format statistics: %w", err)
	}
	if other > 0 {
		statistics.Formats = append(statistics.Formats, podcast.FormatCount{Type: "other", Count: other})
	}
	return nil
}

// episodeHighlight returns the first episode matching where in order, or nil.
// where and order are fixed SQL fragments from this file, never input.
func (s *Store) episodeHighlight(ctx context.Context, where, order string) (*podcast.EpisodeHighlight, error) {
	var highlight podcast.EpisodeHighlight
	var publishedAt sql.NullString
	err := s.db.QueryRowContext(ctx, `
		SELECT e.id, e.title, f.title, e.published_at, e.duration_seconds
		FROM episodes e JOIN feeds f ON f.id = e.feed_id
		WHERE `+where+`
		ORDER BY `+order+`
		LIMIT 1`).Scan(&highlight.EpisodeID, &highlight.Title, &highlight.FeedTitle, &publishedAt, &highlight.DurationSeconds)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("load episode highlight: %w", err)
	}
	highlight.PublishedAt = parseOptionalTime(publishedAt)
	return &highlight, nil
}

// DatabaseInternals describes the SQLite file.
type DatabaseInternals struct {
	PageSize      int64
	PageCount     int64
	FreelistPages int64
	JournalMode   string
	SQLiteVersion string
}

// DatabaseInternals reads SQLite pragmas for the System page.
func (s *Store) DatabaseInternals(ctx context.Context) (DatabaseInternals, error) {
	var internals DatabaseInternals
	for _, query := range []struct {
		sql    string
		target any
	}{
		{"PRAGMA page_size", &internals.PageSize},
		{"PRAGMA page_count", &internals.PageCount},
		{"PRAGMA freelist_count", &internals.FreelistPages},
		{"PRAGMA journal_mode", &internals.JournalMode},
		{"SELECT sqlite_version()", &internals.SQLiteVersion},
	} {
		if err := s.db.QueryRowContext(ctx, query.sql).Scan(query.target); err != nil {
			return DatabaseInternals{}, fmt.Errorf("read database internals: %w", err)
		}
	}
	return internals, nil
}
