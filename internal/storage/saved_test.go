package storage

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"testing"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
)

func openSavedTestStore(t *testing.T) *Store {
	t.Helper()
	store, err := Open(context.Background(), filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	return store
}

func TestSavedPodcastsSaveListAndDelete(t *testing.T) {
	ctx := context.Background()
	store := openSavedTestStore(t)

	if saved, err := store.ListSavedPodcasts(ctx); err != nil || len(saved) != 0 {
		t.Fatalf("empty list = %v, %v", saved, err)
	}
	earlier := time.Date(2026, 12, 20, 8, 0, 0, 0, time.UTC)
	first, created, err := store.SavePodcast(ctx, podcast.SavedPodcast{
		FeedURL: "https://first.example/feed", Title: "First", Author: "Host", ArtworkURL: "https://first.example/art.jpg",
		Description: "About the first.", SavedAt: earlier,
	})
	if err != nil || !created || first.ID == 0 || !first.SavedAt.Equal(earlier) {
		t.Fatalf("SavePodcast(first) = %+v, %v, %v", first, created, err)
	}
	second, created, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: "https://second.example/feed", Title: "Second"})
	if err != nil || !created || second.SavedAt.IsZero() {
		t.Fatalf("SavePodcast(second) = %+v, %v, %v", second, created, err)
	}

	saved, err := store.ListSavedPodcasts(ctx)
	if err != nil || len(saved) != 2 {
		t.Fatalf("list = %v, %v", saved, err)
	}
	// Most recently saved first, and every field survives the round trip.
	if saved[0].ID != second.ID || saved[1] != first {
		t.Fatalf("list = %+v, want second then %+v", saved, first)
	}

	// The same show under another scheme, host case or trailing slash is not saved twice.
	again, created, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: "http://FIRST.example/feed/", Title: "Renamed"})
	if err != nil || created || again != first {
		t.Fatalf("repeat SavePodcast() = %+v, %v, %v; want the stored entry", again, created, err)
	}

	if err := store.DeleteSavedPodcast(ctx, first.ID); err != nil {
		t.Fatalf("DeleteSavedPodcast() error = %v", err)
	}
	if err := store.DeleteSavedPodcast(ctx, first.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second delete error = %v, want ErrNotFound", err)
	}
	if saved, err := store.ListSavedPodcasts(ctx); err != nil || len(saved) != 1 || saved[0].ID != second.ID {
		t.Fatalf("list after delete = %v, %v", saved, err)
	}
	// Ids are not reused, so a stale client cannot remove a later entry by accident.
	third, _, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: "https://third.example/feed"})
	if err != nil || third.ID <= second.ID {
		t.Fatalf("third = %+v, %v", third, err)
	}
}

func TestSavingAPodcastStoresNoFeedOrEpisode(t *testing.T) {
	ctx := context.Background()
	store := openSavedTestStore(t)

	if _, _, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: "https://later.example/feed", Title: "Later"}); err != nil {
		t.Fatalf("SavePodcast() error = %v", err)
	}

	for _, table := range []string{"feeds", "episodes"} {
		var count int
		if err := store.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM "+table).Scan(&count); err != nil || count != 0 {
			t.Fatalf("%s rows = %d, %v", table, count, err)
		}
	}
}

func TestSubscribingRemovesTheSavedPodcast(t *testing.T) {
	ctx := context.Background()
	store := openSavedTestStore(t)
	for _, feedURL := range []string{"http://later.example/feed/", "https://other.example/feed"} {
		if _, _, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: feedURL}); err != nil {
			t.Fatalf("SavePodcast(%s) error = %v", feedURL, err)
		}
	}

	// Subscribed under the https address, as an OPML import or the subscribe form would.
	if _, created, err := store.AddFeed(ctx, "https://later.example/feed"); err != nil || !created {
		t.Fatalf("AddFeed() created = %v, error = %v", created, err)
	}

	saved, err := store.ListSavedPodcasts(ctx)
	if err != nil || len(saved) != 1 || saved[0].FeedURL != "https://other.example/feed" {
		t.Fatalf("saved after subscribing = %+v, %v", saved, err)
	}
	if _, _, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: "http://LATER.example/feed"}); !errors.Is(err, podcast.ErrAlreadySubscribed) {
		t.Fatalf("saving a subscribed show error = %v, want ErrAlreadySubscribed", err)
	}

	// Adding the feed again creates nothing and leaves the list alone.
	if _, created, err := store.AddFeed(ctx, "https://later.example/feed"); err != nil || created {
		t.Fatalf("repeat AddFeed() created = %v, error = %v", created, err)
	}
	if saved, err := store.ListSavedPodcasts(ctx); err != nil || len(saved) != 1 {
		t.Fatalf("saved after repeat = %+v, %v", saved, err)
	}

	// After unsubscribing the show can be saved again.
	feed, err := store.FeedByURL(ctx, "https://later.example/feed")
	if err != nil {
		t.Fatalf("FeedByURL() error = %v", err)
	}
	if err := store.DeleteFeed(ctx, feed.ID); err != nil {
		t.Fatalf("DeleteFeed() error = %v", err)
	}
	if _, created, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: "https://later.example/feed"}); err != nil || !created {
		t.Fatalf("saving after unsubscribing created = %v, error = %v", created, err)
	}
}

func TestSavedPodcastListIsBounded(t *testing.T) {
	ctx := context.Background()
	store := openSavedTestStore(t)
	for index := range podcast.MaxSavedPodcasts {
		if _, _, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: fmt.Sprintf("https://example.com/%d.xml", index)}); err != nil {
			t.Fatalf("SavePodcast(%d) error = %v", index, err)
		}
	}

	if _, _, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: "https://example.com/one-too-many.xml"}); !errors.Is(err, podcast.ErrSavedListFull) {
		t.Fatalf("error = %v, want ErrSavedListFull", err)
	}
	// A show already on the full list still answers with its entry.
	if _, created, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: "https://example.com/0.xml"}); err != nil || created {
		t.Fatalf("repeat on a full list created = %v, error = %v", created, err)
	}
}

// A database from before the saved list gains the table on the next start and
// keeps its subscriptions.
func TestSavedPodcastsMigrationUpgradesAnExistingDatabase(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "castdock.db")
	store, err := Open(ctx, path, discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	if _, _, err := store.AddFeed(ctx, "https://example.com/feed.xml"); err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	for _, statement := range []string{"DROP TABLE saved_podcasts", "DELETE FROM schema_migrations WHERE version = 9"} {
		if _, err := store.db.ExecContext(ctx, statement); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	store.Close()

	store, err = Open(ctx, path, discardLogger())
	if err != nil {
		t.Fatalf("Open() after upgrade error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	if feeds, err := store.ListFeeds(ctx); err != nil || len(feeds) != 1 {
		t.Fatalf("feeds after upgrade = %v, %v", feeds, err)
	}
	if _, created, err := store.SavePodcast(ctx, podcast.SavedPodcast{FeedURL: "https://later.example/feed"}); err != nil || !created {
		t.Fatalf("SavePodcast() after upgrade created = %v, error = %v", created, err)
	}
}
