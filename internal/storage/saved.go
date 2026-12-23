package storage

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
)

const savedPodcastSelect = `
	SELECT id, feed_url, title, author, artwork_url, description, saved_at
	FROM saved_podcasts`

// ListSavedPodcasts returns the saved-for-later list, most recently saved first.
func (s *Store) ListSavedPodcasts(ctx context.Context) ([]podcast.SavedPodcast, error) {
	rows, err := s.db.QueryContext(ctx, savedPodcastSelect+" ORDER BY saved_at DESC, id DESC")
	if err != nil {
		return nil, fmt.Errorf("list saved podcasts: %w", err)
	}
	defer rows.Close()
	var saved []podcast.SavedPodcast
	for rows.Next() {
		item, err := scanSavedPodcast(rows)
		if err != nil {
			return nil, err
		}
		saved = append(saved, item)
	}
	return saved, rows.Err()
}

// SavePodcast adds a podcast to the saved-for-later list and reports whether
// a row was created. A show that is already saved is returned as it was
// stored. A show the library is subscribed to is refused with
// podcast.ErrAlreadySubscribed, and a full list with podcast.ErrSavedListFull.
// Nothing is fetched and no feed or episode row is written.
func (s *Store) SavePodcast(ctx context.Context, input podcast.SavedPodcast) (podcast.SavedPodcast, bool, error) {
	key := podcast.FeedKey(input.FeedURL)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return podcast.SavedPodcast{}, false, fmt.Errorf("begin podcast save: %w", err)
	}
	defer tx.Rollback()

	existing, err := scanSavedPodcast(tx.QueryRowContext(ctx, savedPodcastSelect+" WHERE feed_key = ?", key))
	if err == nil {
		return existing, false, nil
	}
	if !errors.Is(err, ErrNotFound) {
		return podcast.SavedPodcast{}, false, err
	}
	subscribed, err := subscribedFeedKeyTx(ctx, tx, key)
	if err != nil {
		return podcast.SavedPodcast{}, false, err
	}
	if subscribed {
		return podcast.SavedPodcast{}, false, podcast.ErrAlreadySubscribed
	}
	var count int
	if err := tx.QueryRowContext(ctx, "SELECT COUNT(*) FROM saved_podcasts").Scan(&count); err != nil {
		return podcast.SavedPodcast{}, false, fmt.Errorf("count saved podcasts: %w", err)
	}
	if count >= podcast.MaxSavedPodcasts {
		return podcast.SavedPodcast{}, false, podcast.ErrSavedListFull
	}

	saved := input
	if saved.SavedAt.IsZero() {
		saved.SavedAt = time.Now()
	}
	saved.SavedAt = saved.SavedAt.UTC()
	result, err := tx.ExecContext(ctx, `
		INSERT INTO saved_podcasts(feed_url, feed_key, title, author, artwork_url, description, saved_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`,
		saved.FeedURL, key, saved.Title, saved.Author, saved.ArtworkURL, saved.Description, formatTime(saved.SavedAt))
	if err != nil {
		return podcast.SavedPodcast{}, false, fmt.Errorf("insert saved podcast: %w", err)
	}
	if saved.ID, err = result.LastInsertId(); err != nil {
		return podcast.SavedPodcast{}, false, fmt.Errorf("saved podcast id: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return podcast.SavedPodcast{}, false, fmt.Errorf("commit podcast save: %w", err)
	}
	return saved, true, nil
}

// DeleteSavedPodcast removes one podcast from the saved-for-later list.
func (s *Store) DeleteSavedPodcast(ctx context.Context, id int64) error {
	result, err := s.db.ExecContext(ctx, "DELETE FROM saved_podcasts WHERE id = ?", id)
	if err != nil {
		return fmt.Errorf("delete saved podcast: %w", err)
	}
	if rows, _ := result.RowsAffected(); rows == 0 {
		return ErrNotFound
	}
	return nil
}

// subscribedFeedKeyTx reports whether a subscription has the given feed key.
// Feeds store only their URL, so the keys are compared here.
func subscribedFeedKeyTx(ctx context.Context, tx *sql.Tx, key string) (bool, error) {
	rows, err := tx.QueryContext(ctx, "SELECT url FROM feeds")
	if err != nil {
		return false, fmt.Errorf("list feed URLs: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var feedURL string
		if err := rows.Scan(&feedURL); err != nil {
			return false, fmt.Errorf("scan feed URL: %w", err)
		}
		if podcast.FeedKey(feedURL) == key {
			return true, nil
		}
	}
	return false, rows.Err()
}

func scanSavedPodcast(row scanner) (podcast.SavedPodcast, error) {
	var saved podcast.SavedPodcast
	var savedAt string
	err := row.Scan(&saved.ID, &saved.FeedURL, &saved.Title, &saved.Author, &saved.ArtworkURL, &saved.Description, &savedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return podcast.SavedPodcast{}, ErrNotFound
	}
	if err != nil {
		return podcast.SavedPodcast{}, fmt.Errorf("scan saved podcast: %w", err)
	}
	saved.SavedAt = parseTime(savedAt)
	return saved, nil
}
