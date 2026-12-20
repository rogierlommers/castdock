package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
)

// chapterInputsChanged is an upsert condition: true when the inputs of an
// earlier chapter lookup no longer match the feed. Inline chapters are not a
// lookup; syncInlineChaptersTx handles them after the upsert.
const chapterInputsChanged = `(episodes.chapters_url <> excluded.chapters_url
	OR episodes.enclosure_url <> excluded.enclosure_url)`

// syncInlineChaptersTx brings an episode's chapters in line with what the feed
// carries inline, given the status and source the upsert left behind.
//
// Inline chapters that match the stored ones are left alone, so a refresh does
// not delete and re-insert every chapter of every episode. When a feed stops
// carrying them, the stored copy is dropped and a lookup is requested once:
// the source is cleared with it, so later refreshes do not reset the lookup's
// attempts and retry time again, and repeated failures still end in `failed`.
func syncInlineChaptersTx(ctx context.Context, tx *sql.Tx, episodeID int64, status podcast.ChapterStatus, source podcast.ChapterSource, inline []podcast.Chapter, now string) error {
	if inline == nil {
		if source != podcast.ChapterSourcePSC {
			return nil
		}
		if _, err := tx.ExecContext(ctx, `DELETE FROM episode_chapters WHERE episode_id = ?`, episodeID); err != nil {
			return fmt.Errorf("clear dropped inline chapters: %w", err)
		}
		_, err := tx.ExecContext(ctx, `
			UPDATE episodes SET chapters_status = 'pending', chapters_source = '', chapters_attempts = 0,
			chapters_retry_at = NULL, chapters_error = ''
			WHERE id = ?`, episodeID)
		if err != nil {
			return fmt.Errorf("request chapter lookup: %w", err)
		}
		return nil
	}
	inline = podcast.NormalizeChapters(inline)
	unchanged, err := inlineChaptersStoredTx(ctx, tx, episodeID, status, source, inline)
	if err != nil || unchanged {
		return err
	}
	return replaceChaptersTx(ctx, tx, episodeID, podcast.ChapterSourcePSC, inline, now)
}

// inlineChaptersStoredTx reports whether the episode already holds exactly
// these inline chapters as a completed result.
func inlineChaptersStoredTx(ctx context.Context, tx *sql.Tx, episodeID int64, status podcast.ChapterStatus, source podcast.ChapterSource, inline []podcast.Chapter) (bool, error) {
	if len(inline) == 0 {
		return status == podcast.ChapterStatusNone && source == podcast.ChapterSourceNone, nil
	}
	if status != podcast.ChapterStatusFetched || source != podcast.ChapterSourcePSC {
		return false, nil
	}
	rows, err := tx.QueryContext(ctx, `
		SELECT start_seconds, end_seconds, title, url, image_url, hidden
		FROM episode_chapters WHERE episode_id = ? ORDER BY ordinal`, episodeID)
	if err != nil {
		return false, fmt.Errorf("load stored chapters: %w", err)
	}
	defer rows.Close()
	index := 0
	for rows.Next() {
		var stored podcast.Chapter
		var end sql.NullFloat64
		if err := rows.Scan(&stored.StartSeconds, &end, &stored.Title, &stored.URL, &stored.ImageURL, &stored.Hidden); err != nil {
			return false, fmt.Errorf("scan stored chapter: %w", err)
		}
		if index >= len(inline) {
			return false, nil
		}
		want := inline[index]
		sameEnd := end.Valid == (want.EndSeconds != nil) && (!end.Valid || end.Float64 == *want.EndSeconds)
		if !sameEnd || stored.StartSeconds != want.StartSeconds || stored.Title != want.Title ||
			stored.URL != want.URL || stored.ImageURL != want.ImageURL || stored.Hidden != want.Hidden {
			return false, nil
		}
		index++
	}
	if err := rows.Err(); err != nil {
		return false, fmt.Errorf("load stored chapters: %w", err)
	}
	return index == len(inline), nil
}

// EpisodeChapters returns an episode's chapter status and stored chapters.
func (s *Store) EpisodeChapters(ctx context.Context, episodeID int64) (podcast.EpisodeChapters, error) {
	var result podcast.EpisodeChapters
	err := s.db.QueryRowContext(ctx, `SELECT chapters_status, chapters_source FROM episodes WHERE id = ?`, episodeID).
		Scan(&result.Status, &result.Source)
	if errors.Is(err, sql.ErrNoRows) {
		return podcast.EpisodeChapters{}, ErrNotFound
	}
	if err != nil {
		return podcast.EpisodeChapters{}, fmt.Errorf("load chapter status: %w", err)
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT start_seconds, end_seconds, title, url, image_url, hidden
		FROM episode_chapters WHERE episode_id = ? ORDER BY ordinal`, episodeID)
	if err != nil {
		return podcast.EpisodeChapters{}, fmt.Errorf("load chapters: %w", err)
	}
	defer rows.Close()
	result.Chapters = []podcast.Chapter{}
	for rows.Next() {
		var chapter podcast.Chapter
		var end sql.NullFloat64
		if err := rows.Scan(&chapter.StartSeconds, &end, &chapter.Title, &chapter.URL, &chapter.ImageURL, &chapter.Hidden); err != nil {
			return podcast.EpisodeChapters{}, fmt.Errorf("scan chapter: %w", err)
		}
		if end.Valid {
			value := end.Float64
			chapter.EndSeconds = &value
		}
		result.Chapters = append(result.Chapters, chapter)
	}
	if err := rows.Err(); err != nil {
		return podcast.EpisodeChapters{}, fmt.Errorf("load chapters: %w", err)
	}
	return result, nil
}

// ChapterTarget returns what a chapter lookup needs for one episode.
func (s *Store) ChapterTarget(ctx context.Context, episodeID int64) (podcast.ChapterTarget, error) {
	row := s.db.QueryRowContext(ctx, chapterTargetSelect+` WHERE id = ?`, episodeID)
	target, err := scanChapterTarget(row)
	if errors.Is(err, sql.ErrNoRows) {
		return podcast.ChapterTarget{}, ErrNotFound
	}
	return target, err
}

// PendingChapterTargets lists inbox and queued episodes whose chapters are
// due for a lookup, queued episodes first. Archived history is looked up only
// on request.
func (s *Store) PendingChapterTargets(ctx context.Context, now time.Time, limit int) ([]podcast.ChapterTarget, error) {
	rows, err := s.db.QueryContext(ctx, chapterTargetSelect+`
		WHERE chapters_status = 'pending'
		  AND state IN ('inbox', 'queued')
		  AND (chapters_retry_at IS NULL OR chapters_retry_at <= ?)
		ORDER BY CASE state WHEN 'queued' THEN 0 ELSE 1 END, queue_position, published_at DESC, id DESC
		LIMIT ?`, formatTime(now), limit)
	if err != nil {
		return nil, fmt.Errorf("list pending chapter lookups: %w", err)
	}
	defer rows.Close()
	var targets []podcast.ChapterTarget
	for rows.Next() {
		target, err := scanChapterTarget(rows)
		if err != nil {
			return nil, err
		}
		targets = append(targets, target)
	}
	return targets, rows.Err()
}

const chapterTargetSelect = `
	SELECT id, chapters_url, enclosure_url, enclosure_type, chapters_status, chapters_attempts, chapters_retry_at
	FROM episodes`

func scanChapterTarget(row scanner) (podcast.ChapterTarget, error) {
	var target podcast.ChapterTarget
	var retryAt sql.NullString
	err := row.Scan(&target.EpisodeID, &target.ChaptersURL, &target.EnclosureURL, &target.EnclosureType, &target.Status, &target.Attempts, &retryAt)
	target.RetryAt = parseOptionalTime(retryAt)
	return target, err
}

// SaveEpisodeChapters stores the result of a successful lookup. It reports
// false, storing nothing, when the episode's chapter inputs changed while the
// lookup ran.
func (s *Store) SaveEpisodeChapters(ctx context.Context, target podcast.ChapterTarget, source podcast.ChapterSource, chapters []podcast.Chapter) (bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return false, fmt.Errorf("begin chapter save: %w", err)
	}
	defer tx.Rollback()
	current, err := matchingChapterTargetTx(ctx, tx, target)
	if err != nil || !current {
		return false, err
	}
	if err := replaceChaptersTx(ctx, tx, target.EpisodeID, source, chapters, formatTime(time.Now())); err != nil {
		return false, err
	}
	if err := tx.Commit(); err != nil {
		return false, fmt.Errorf("commit chapter save: %w", err)
	}
	return true, nil
}

// MarkChapterLookupFailed records a failed lookup. With a retry time the
// episode stays pending until then; without one it is marked failed.
func (s *Store) MarkChapterLookupFailed(ctx context.Context, target podcast.ChapterTarget, lookupErr error, retryAt *time.Time) error {
	status := podcast.ChapterStatusFailed
	var retry any
	if retryAt != nil {
		status = podcast.ChapterStatusPending
		retry = formatTime(*retryAt)
	}
	_, err := s.db.ExecContext(ctx, `
		UPDATE episodes SET chapters_status = ?, chapters_attempts = chapters_attempts + 1,
		chapters_retry_at = ?, chapters_error = ?
		WHERE id = ? AND chapters_url = ? AND enclosure_url = ? AND chapters_status = 'pending'`,
		status, retry, truncate(lookupErr.Error(), 1000), target.EpisodeID, target.ChaptersURL, target.EnclosureURL)
	if err != nil {
		return fmt.Errorf("mark chapter lookup failed: %w", err)
	}
	return nil
}

func matchingChapterTargetTx(ctx context.Context, tx *sql.Tx, target podcast.ChapterTarget) (bool, error) {
	var matches int
	err := tx.QueryRowContext(ctx, `
		SELECT COUNT(*) FROM episodes
		WHERE id = ? AND chapters_url = ? AND enclosure_url = ? AND chapters_status = 'pending'`,
		target.EpisodeID, target.ChaptersURL, target.EnclosureURL).Scan(&matches)
	if err != nil {
		return false, fmt.Errorf("check chapter target: %w", err)
	}
	return matches == 1, nil
}

// replaceChaptersTx replaces an episode's chapters and marks the lookup
// complete: fetched when chapters remain after normalization, none otherwise.
func replaceChaptersTx(ctx context.Context, tx *sql.Tx, episodeID int64, source podcast.ChapterSource, chapters []podcast.Chapter, now string) error {
	chapters = podcast.NormalizeChapters(chapters)
	if _, err := tx.ExecContext(ctx, `DELETE FROM episode_chapters WHERE episode_id = ?`, episodeID); err != nil {
		return fmt.Errorf("clear chapters: %w", err)
	}
	for ordinal, chapter := range chapters {
		var end any
		if chapter.EndSeconds != nil {
			end = *chapter.EndSeconds
		}
		_, err := tx.ExecContext(ctx, `
			INSERT INTO episode_chapters(episode_id, ordinal, start_seconds, end_seconds, title, url, image_url, hidden)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
			episodeID, ordinal, chapter.StartSeconds, end, chapter.Title, chapter.URL, chapter.ImageURL, chapter.Hidden)
		if err != nil {
			return fmt.Errorf("insert chapter: %w", err)
		}
	}
	status := podcast.ChapterStatusFetched
	if len(chapters) == 0 {
		status = podcast.ChapterStatusNone
		source = podcast.ChapterSourceNone
	}
	_, err := tx.ExecContext(ctx, `
		UPDATE episodes SET chapters_status = ?, chapters_source = ?, chapters_retry_at = NULL,
		chapters_error = '', updated_at = ?
		WHERE id = ?`, status, source, now, episodeID)
	if err != nil {
		return fmt.Errorf("update chapter status: %w", err)
	}
	return nil
}
