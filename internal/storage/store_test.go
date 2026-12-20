package storage

import (
	"bytes"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	authn "github.com/rlommers/castdock/internal/auth"
	"github.com/rlommers/castdock/internal/playback"
	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/migrations"
)

func discardLogger() *slog.Logger {
	return slog.New(slog.NewTextHandler(io.Discard, nil))
}

func TestStoreFeedEpisodeAndPlayback(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })

	feed, created, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil || !created {
		t.Fatalf("AddFeed() = %+v, %v, %v", feed, created, err)
	}
	if _, duplicate, err := store.AddFeed(ctx, feed.URL); err != nil || duplicate {
		t.Fatalf("duplicate AddFeed() created = %v, error = %v", duplicate, err)
	}
	published := time.Date(2026, 11, 7, 8, 0, 0, 0, time.UTC)
	err = store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{
		Title: "Example podcast",
		Episodes: []podcast.ParsedEpisode{{
			GUID: "episode-1", Title: "Episode one", PublishedAt: &published,
			Description: "Formatted notes", DescriptionHTML: "<p><strong>Formatted</strong> notes</p>",
			EnclosureURL: "https://cdn.example.com/one.mp3", DurationSeconds: 120,
		}},
	}, true)
	if err != nil {
		t.Fatalf("SaveParsedFeed() error = %v", err)
	}
	refreshedFeed, err := store.Feed(ctx, feed.ID)
	if err != nil {
		t.Fatalf("Feed() error = %v", err)
	}
	if refreshedFeed.LastChecked == nil || refreshedFeed.LastEpisodePublished == nil || !refreshedFeed.LastEpisodePublished.Equal(published) {
		t.Fatalf("feed dates = checked %v, latest episode %v", refreshedFeed.LastChecked, refreshedFeed.LastEpisodePublished)
	}
	if refreshedFeed.PlaybackSpeed != 1.0 {
		t.Fatalf("default PlaybackSpeed = %v", refreshedFeed.PlaybackSpeed)
	}
	if err := store.UpdateFeedPlaybackSpeed(ctx, feed.ID, 1.5); err != nil {
		t.Fatalf("UpdateFeedPlaybackSpeed() error = %v", err)
	}
	refreshedFeed, err = store.Feed(ctx, feed.ID)
	if err != nil || refreshedFeed.PlaybackSpeed != 1.5 {
		t.Fatalf("updated PlaybackSpeed = %v, error = %v", refreshedFeed.PlaybackSpeed, err)
	}
	if err := store.UpdateFeedPlaybackSpeed(ctx, feed.ID, 3.5); err == nil {
		t.Fatal("UpdateFeedPlaybackSpeed() expected range error")
	}
	episodes, err := store.EpisodesForFeed(ctx, feed.ID, 100, 0)
	if err != nil || len(episodes) != 1 {
		t.Fatalf("EpisodesForFeed() = %+v, %v", episodes, err)
	}
	if episodes[0].DescriptionHTML != "<p><strong>Formatted</strong> notes</p>" {
		t.Fatalf("DescriptionHTML = %q", episodes[0].DescriptionHTML)
	}

	newer := time.Now().UTC()
	_, err = store.SavePlayback(ctx, playback.State{
		EpisodeID: episodes[0].ID, Position: 30, Duration: 120,
		Playing: true, ClientUpdatedAt: newer,
	})
	if err != nil {
		t.Fatalf("SavePlayback() error = %v", err)
	}
	// An out-of-order request must not overwrite newer progress.
	_, err = store.SavePlayback(ctx, playback.State{
		EpisodeID: episodes[0].ID, Position: 10, Duration: 120,
		ClientUpdatedAt: newer.Add(-time.Second),
	})
	if err != nil {
		t.Fatalf("stale SavePlayback() error = %v", err)
	}
	got, err := store.Episode(ctx, episodes[0].ID)
	if err != nil {
		t.Fatalf("Episode() error = %v", err)
	}
	if got.PositionSeconds != 30 || !got.Playing {
		t.Fatalf("Episode() playback = %+v", got)
	}
	nowPlaying, err := store.CurrentPlayingEpisode(ctx)
	if err != nil || nowPlaying.ID != episodes[0].ID {
		t.Fatalf("CurrentPlayingEpisode() = %+v, %v", nowPlaying, err)
	}
	_, err = store.SavePlayback(ctx, playback.State{
		EpisodeID: episodes[0].ID, Position: 30, Duration: 120,
		ClientUpdatedAt: newer.Add(time.Second),
	})
	if err != nil {
		t.Fatalf("stop playback: %v", err)
	}
	if _, err := store.CurrentPlayingEpisode(ctx); !errors.Is(err, ErrNotFound) {
		t.Fatalf("CurrentPlayingEpisode() after stop error = %v, want ErrNotFound", err)
	}
}

func TestLaterRefreshArchivesBackCatalogueAdditions(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	at := func(year int, month time.Month, day int) *time.Time {
		value := time.Date(year, month, day, 8, 0, 0, 0, time.UTC)
		return &value
	}
	newest := podcast.ParsedEpisode{GUID: "newest", Title: "Newest", PublishedAt: at(2026, 12, 9)}
	if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{Title: "Example", Episodes: []podcast.ParsedEpisode{newest}}, true); err != nil {
		t.Fatalf("initial SaveParsedFeed() error = %v", err)
	}
	updated := podcast.ParsedFeed{Title: "Example", Episodes: []podcast.ParsedEpisode{
		newest,
		{GUID: "released", Title: "Released after the newest", PublishedAt: at(2026, 12, 15)},
		{GUID: "backdated", Title: "Within the grace period", PublishedAt: at(2026, 12, 3)},
		{GUID: "undated", Title: "Without a publish date"},
		{GUID: "back-catalogue", Title: "Years old", PublishedAt: at(2016, 5, 11)},
		{GUID: "just-too-old", Title: "Just before the grace period", PublishedAt: at(2026, 12, 1)},
	}}
	if err := store.SaveParsedFeed(ctx, feed.ID, updated, false); err != nil {
		t.Fatalf("later SaveParsedFeed() error = %v", err)
	}
	episodes, err := store.EpisodesForFeed(ctx, feed.ID, 10, 0)
	if err != nil {
		t.Fatalf("EpisodesForFeed() error = %v", err)
	}
	got := map[string]podcast.EpisodeState{}
	for _, episode := range episodes {
		got[episode.GUID] = episode.State
	}
	want := map[string]podcast.EpisodeState{
		"newest":         podcast.EpisodeStateArchived,
		"released":       podcast.EpisodeStateInbox,
		"backdated":      podcast.EpisodeStateInbox,
		"undated":        podcast.EpisodeStateInbox,
		"back-catalogue": podcast.EpisodeStateArchived,
		"just-too-old":   podcast.EpisodeStateArchived,
	}
	for guid, state := range want {
		if got[guid] != state {
			t.Errorf("state of %q = %q, want %q", guid, got[guid], state)
		}
	}

	// An episode already in the inbox keeps its state when a later refresh
	// moves the cutoff past it; only newly seen episodes are classified.
	later := podcast.ParsedFeed{Title: "Example", Episodes: append(updated.Episodes,
		podcast.ParsedEpisode{GUID: "much-later", Title: "Much later", PublishedAt: at(2027, 3, 1)})}
	if err := store.SaveParsedFeed(ctx, feed.ID, later, false); err != nil {
		t.Fatalf("third SaveParsedFeed() error = %v", err)
	}
	inbox, err := store.InboxEpisodes(ctx)
	if err != nil || len(inbox) != 4 {
		t.Fatalf("InboxEpisodes() = %+v, %v, want released, backdated, undated and much-later", inbox, err)
	}
}

// Scheduled refreshes save several feeds at once. A later refresh reads before
// it writes, so a deferred transaction would fail with SQLITE_BUSY without
// waiting as soon as another worker commits; transactions must take the write
// lock up front so busy_timeout applies.
func TestConcurrentLaterRefreshesDoNotFailWithBusy(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	const feeds = 8
	const rounds = 5
	published := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	parsed := func(feed, round int) podcast.ParsedFeed {
		episodes := make([]podcast.ParsedEpisode, 0, 20)
		for i := range 20 {
			at := published.Add(time.Duration(i) * time.Hour)
			episodes = append(episodes, podcast.ParsedEpisode{
				GUID: fmt.Sprintf("feed-%d-episode-%d", feed, i), Title: fmt.Sprintf("Round %d", round), PublishedAt: &at,
			})
		}
		return podcast.ParsedFeed{Title: fmt.Sprintf("Feed %d", feed), Episodes: episodes}
	}
	ids := make([]int64, feeds)
	for i := range feeds {
		feed, _, err := store.AddFeed(ctx, fmt.Sprintf("https://example.com/%d.xml", i))
		if err != nil {
			t.Fatalf("AddFeed() error = %v", err)
		}
		if err := store.SaveParsedFeed(ctx, feed.ID, parsed(i, 0), true); err != nil {
			t.Fatalf("initial SaveParsedFeed() error = %v", err)
		}
		ids[i] = feed.ID
	}

	errs := make(chan error, feeds*rounds)
	var wg sync.WaitGroup
	for i := range feeds {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for round := 1; round <= rounds; round++ {
				if err := store.SaveParsedFeed(ctx, ids[i], parsed(i, round), false); err != nil {
					errs <- err
				}
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Errorf("concurrent SaveParsedFeed() error = %v", err)
	}
}

func TestLaterRefreshWithoutDatedEpisodesKeepsInbox(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	// An empty or undated first refresh gives no reference point, so nothing
	// counts as back catalogue yet.
	if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{Title: "Example"}, true); err != nil {
		t.Fatalf("initial SaveParsedFeed() error = %v", err)
	}
	old := time.Date(2019, 1, 1, 8, 0, 0, 0, time.UTC)
	if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{Title: "Example", Episodes: []podcast.ParsedEpisode{{GUID: "first", Title: "First", PublishedAt: &old}}}, false); err != nil {
		t.Fatalf("later SaveParsedFeed() error = %v", err)
	}
	inbox, err := store.InboxEpisodes(ctx)
	if err != nil || len(inbox) != 1 || inbox[0].GUID != "first" {
		t.Fatalf("InboxEpisodes() = %+v, %v", inbox, err)
	}
}

func TestEpisodeLifecycleAndQueueOrdering(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	oldPublished := time.Date(2026, 11, 6, 8, 0, 0, 0, time.UTC)
	newPublished := oldPublished.Add(24 * time.Hour)
	initial := podcast.ParsedFeed{Title: "Example", ImageURL: "https://example.com/feed-cover.jpg", Episodes: []podcast.ParsedEpisode{{GUID: "old", Title: "Old episode", PublishedAt: &oldPublished}}}
	if err := store.SaveParsedFeed(ctx, feed.ID, initial, true); err != nil {
		t.Fatalf("initial SaveParsedFeed() error = %v", err)
	}
	updated := podcast.ParsedFeed{Title: "Example", ImageURL: "https://example.com/feed-cover.jpg", Episodes: []podcast.ParsedEpisode{
		{GUID: "old", Title: "Old episode updated", PublishedAt: &oldPublished},
		{GUID: "new", Title: "New episode", PublishedAt: &newPublished},
	}}
	if err := store.SaveParsedFeed(ctx, feed.ID, updated, false); err != nil {
		t.Fatalf("later SaveParsedFeed() error = %v", err)
	}
	episodes, err := store.EpisodesForFeed(ctx, feed.ID, 10, 0)
	if err != nil || len(episodes) != 2 {
		t.Fatalf("EpisodesForFeed() = %+v, %v", episodes, err)
	}
	byGUID := map[string]podcast.Episode{episodes[0].GUID: episodes[0], episodes[1].GUID: episodes[1]}
	if byGUID["old"].State != podcast.EpisodeStateArchived || byGUID["new"].State != podcast.EpisodeStateInbox {
		t.Fatalf("unexpected states: old=%s new=%s", byGUID["old"].State, byGUID["new"].State)
	}
	if byGUID["new"].FeedImageURL != "https://example.com/feed-cover.jpg" {
		t.Fatalf("FeedImageURL = %q", byGUID["new"].FeedImageURL)
	}
	inbox, err := store.InboxEpisodes(ctx)
	if err != nil || len(inbox) != 1 || inbox[0].GUID != "new" {
		t.Fatalf("InboxEpisodes() = %+v, %v", inbox, err)
	}
	recent, err := store.RecentEpisodes(ctx, "", 10, 0)
	if err != nil || len(recent) != 2 || recent[0].GUID != "new" {
		t.Fatalf("RecentEpisodes() = %+v, %v", recent, err)
	}
	recent, err = store.RecentEpisodes(ctx, "  OLD ", 10, 0)
	if err != nil || len(recent) != 1 || recent[0].GUID != "old" {
		t.Fatalf("RecentEpisodes() title search = %+v, %v", recent, err)
	}
	recent, err = store.RecentEpisodes(ctx, "exam", 10, 0)
	if err != nil || len(recent) != 2 || recent[0].GUID != "new" || recent[1].GUID != "old" {
		t.Fatalf("RecentEpisodes() podcast search must keep newest first = %+v, %v", recent, err)
	}
	for _, literal := range []string{"%", "_", "New_episode"} {
		if found, err := store.RecentEpisodes(ctx, literal, 10, 0); err != nil || len(found) != 0 {
			t.Fatalf("RecentEpisodes(%q) must match wildcards literally: %+v, %v", literal, found, err)
		}
	}
	archived, err := store.EpisodesByState(ctx, podcast.EpisodeStateArchived, "Old episode", 10, 0)
	if err != nil || len(archived) != 1 || archived[0].GUID != "old" {
		t.Fatalf("EpisodesByState() search = %+v, %v", archived, err)
	}
	found, err := store.SearchEpisodes(ctx, "  EPISODE ", 10, 0)
	if err != nil || len(found) != 2 || found[0].GUID != "new" || found[1].GUID != "old" {
		t.Fatalf("SearchEpisodes() across states = %+v, %v", found, err)
	}
	for _, literal := range []string{"%", "_", "New_episode", ""} {
		if found, err := store.SearchEpisodes(ctx, literal, 10, 0); err != nil || len(found) != 0 {
			t.Fatalf("SearchEpisodes(%q) must match wildcards literally: %+v, %v", literal, found, err)
		}
	}

	if err := store.SetEpisodeState(ctx, byGUID["old"].ID, podcast.EpisodeStateQueued); err != nil {
		t.Fatalf("queue old episode: %v", err)
	}
	if err := store.SetEpisodeState(ctx, byGUID["new"].ID, podcast.EpisodeStateQueued); err != nil {
		t.Fatalf("queue new episode: %v", err)
	}
	if err := store.MoveQueuedEpisode(ctx, byGUID["new"].ID, -1); err != nil {
		t.Fatalf("move queued episode: %v", err)
	}
	queued, err := store.QueuedEpisodes(ctx)
	if err != nil || len(queued) != 2 || queued[0].GUID != "new" || queued[1].GUID != "old" {
		t.Fatalf("QueuedEpisodes() after move = %+v, %v", queued, err)
	}
	if err := store.ReorderQueuedEpisode(ctx, byGUID["new"].ID, 2); err != nil {
		t.Fatalf("ReorderQueuedEpisode() down: %v", err)
	}
	queued, err = store.QueuedEpisodes(ctx)
	if err != nil || queued[0].GUID != "old" || queued[1].GUID != "new" {
		t.Fatalf("QueuedEpisodes() after drag down = %+v, %v", queued, err)
	}
	if err := store.ReorderQueuedEpisode(ctx, byGUID["new"].ID, 1); err != nil {
		t.Fatalf("ReorderQueuedEpisode() up: %v", err)
	}
	queued, err = store.QueuedEpisodes(ctx)
	if err != nil || queued[0].GUID != "new" || queued[1].GUID != "old" {
		t.Fatalf("QueuedEpisodes() after drag up = %+v, %v", queued, err)
	}
	if err := store.ReorderQueuedEpisode(ctx, byGUID["new"].ID, 3); !errors.Is(err, ErrInvalidQueuePosition) {
		t.Fatalf("ReorderQueuedEpisode() invalid target error = %v", err)
	}

	if err := store.SetEpisodeState(ctx, byGUID["new"].ID, podcast.EpisodeStateArchived); err != nil {
		t.Fatalf("remove queued episode: %v", err)
	}
	if err := store.SetEpisodeState(ctx, byGUID["new"].ID, podcast.EpisodeStateQueued); err != nil {
		t.Fatalf("requeue episode: %v", err)
	}
	advanced, err := store.SavePlayback(ctx, playback.State{
		EpisodeID: byGUID["old"].ID, Position: 60, Duration: 60,
		Completed: true, ClientUpdatedAt: time.Now().UTC(),
	})
	if err != nil || !advanced {
		t.Fatalf("completed SavePlayback() = %v, %v", advanced, err)
	}
	history, err := store.PlayHistoryEpisodes(ctx, 20)
	if err != nil || len(history) != 1 || history[0].GUID != "old" || history[0].PlaybackUpdated == nil {
		t.Fatalf("PlayHistoryEpisodes() = %+v, %v", history, err)
	}
	queued, err = store.QueuedEpisodes(ctx)
	if err != nil || len(queued) != 1 || queued[0].GUID != "new" || queued[0].QueuePosition == nil || *queued[0].QueuePosition != 1 {
		t.Fatalf("QueuedEpisodes() after completion = %+v, %v", queued, err)
	}
	if err := store.MarkEpisodePlayed(ctx, byGUID["new"].ID, time.Time{}); err != nil {
		t.Fatalf("MarkEpisodePlayed() error = %v", err)
	}
	markedPlayed, err := store.Episode(ctx, byGUID["new"].ID)
	if err != nil || !markedPlayed.Completed || markedPlayed.State != podcast.EpisodeStateArchived || markedPlayed.QueuePosition != nil {
		t.Fatalf("marked-played episode = %+v, %v", markedPlayed, err)
	}
	queued, err = store.QueuedEpisodes(ctx)
	if err != nil || len(queued) != 0 {
		t.Fatalf("QueuedEpisodes() after mark played = %+v, %v", queued, err)
	}
	statistics, err := store.LibraryStatistics(ctx)
	if err != nil {
		t.Fatalf("LibraryStatistics() error = %v", err)
	}
	if statistics.FeedCount != 1 || statistics.EpisodeCount != 2 || statistics.QueuedCount != 0 || statistics.ArchivedCount != 2 || statistics.CompletedCount != 2 || statistics.DatabaseBytes <= 0 {
		t.Fatalf("LibraryStatistics() = %+v", statistics)
	}
}

func TestQueueEpisodePlacesNewAndAlreadyQueuedEpisodesTransactionally(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/queue.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	parsed := podcast.ParsedFeed{Title: "Queue", Episodes: []podcast.ParsedEpisode{
		{GUID: "one", Title: "One"}, {GUID: "two", Title: "Two"}, {GUID: "three", Title: "Three"},
	}}
	if err := store.SaveParsedFeed(ctx, feed.ID, parsed, false); err != nil {
		t.Fatalf("SaveParsedFeed() error = %v", err)
	}
	episodes, err := store.EpisodesForFeed(ctx, feed.ID, 10, 0)
	if err != nil {
		t.Fatalf("EpisodesForFeed() error = %v", err)
	}
	byGUID := make(map[string]podcast.Episode, len(episodes))
	for _, episode := range episodes {
		byGUID[episode.GUID] = episode
	}
	if err := store.QueueEpisode(ctx, byGUID["one"].ID, nil); err != nil {
		t.Fatalf("append one: %v", err)
	}
	if err := store.QueueEpisode(ctx, byGUID["two"].ID, nil); err != nil {
		t.Fatalf("append two: %v", err)
	}
	top := 1
	if err := store.QueueEpisode(ctx, byGUID["three"].ID, &top); err != nil {
		t.Fatalf("place three at top: %v", err)
	}
	assertQueuedGUIDs(t, store, []string{"three", "one", "two"})
	if err := store.QueueEpisode(ctx, byGUID["two"].ID, &top); err != nil {
		t.Fatalf("move already queued two to top: %v", err)
	}
	assertQueuedGUIDs(t, store, []string{"two", "three", "one"})
}

func TestSavePlaybackMovesPlayingQueuedEpisodeToTop(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/queue.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	parsed := podcast.ParsedFeed{Title: "Queue", Episodes: []podcast.ParsedEpisode{
		{GUID: "one", Title: "One"}, {GUID: "two", Title: "Two"}, {GUID: "three", Title: "Three"}, {GUID: "inbox", Title: "Inbox"},
	}}
	if err := store.SaveParsedFeed(ctx, feed.ID, parsed, false); err != nil {
		t.Fatalf("SaveParsedFeed() error = %v", err)
	}
	episodes, err := store.EpisodesForFeed(ctx, feed.ID, 10, 0)
	if err != nil {
		t.Fatalf("EpisodesForFeed() error = %v", err)
	}
	ids := map[string]int64{}
	for _, episode := range episodes {
		ids[episode.GUID] = episode.ID
	}
	for _, guid := range []string{"one", "two", "three"} {
		if err := store.QueueEpisode(ctx, ids[guid], nil); err != nil {
			t.Fatalf("queue %s: %v", guid, err)
		}
	}
	at := time.Now().UTC()
	save := func(guid string, state playback.State) {
		t.Helper()
		at = at.Add(time.Second)
		state.EpisodeID, state.Duration, state.ClientUpdatedAt = ids[guid], 60, at
		if _, err := store.SavePlayback(ctx, state); err != nil {
			t.Fatalf("SavePlayback(%s) error = %v", guid, err)
		}
	}

	save("three", playback.State{Position: 1})
	assertQueuedGUIDs(t, store, []string{"one", "two", "three"})

	save("three", playback.State{Position: 2, Playing: true})
	assertQueuedGUIDs(t, store, []string{"three", "one", "two"})

	save("inbox", playback.State{Position: 1, Playing: true})
	assertQueuedGUIDs(t, store, []string{"three", "one", "two"})
	if episode, err := store.Episode(ctx, ids["inbox"]); err != nil || episode.State != podcast.EpisodeStateInbox {
		t.Fatalf("played inbox episode = %+v, %v; want it left in the inbox", episode, err)
	}

	save("two", playback.State{Position: 1, Playing: true})
	assertQueuedGUIDs(t, store, []string{"two", "three", "one"})

	advanced, err := store.SavePlayback(ctx, playback.State{
		EpisodeID: ids["two"], Position: 60, Duration: 60, Completed: true, ClientUpdatedAt: at.Add(time.Second),
	})
	if err != nil || !advanced {
		t.Fatalf("completed SavePlayback() = %v, %v; want queue advance", advanced, err)
	}
	assertQueuedGUIDs(t, store, []string{"three", "one"})
	next, err := store.NextQueuedEpisode(ctx)
	if err != nil || next.GUID != "three" {
		t.Fatalf("NextQueuedEpisode() = %+v, %v; want three", next, err)
	}
}

func TestQueueEpisodeRollsBackPlacementFailure(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/rollback.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{Title: "Rollback", Episodes: []podcast.ParsedEpisode{
		{GUID: "queued", Title: "Queued"}, {GUID: "candidate", Title: "Candidate"},
	}}, false); err != nil {
		t.Fatalf("SaveParsedFeed() error = %v", err)
	}
	episodes, err := store.EpisodesForFeed(ctx, feed.ID, 10, 0)
	if err != nil {
		t.Fatalf("EpisodesForFeed() error = %v", err)
	}
	byGUID := map[string]podcast.Episode{episodes[0].GUID: episodes[0], episodes[1].GUID: episodes[1]}
	if err := store.QueueEpisode(ctx, byGUID["queued"].ID, nil); err != nil {
		t.Fatalf("queue initial episode: %v", err)
	}
	if _, err := store.db.Exec(`CREATE TRIGGER fail_candidate_queue BEFORE UPDATE ON episodes
		WHEN NEW.id = ` + strconv.FormatInt(byGUID["candidate"].ID, 10) + ` AND NEW.state = 'queued'
		BEGIN SELECT RAISE(ABORT, 'forced queue failure'); END`); err != nil {
		t.Fatalf("create failure trigger: %v", err)
	}
	top := 1
	if err := store.QueueEpisode(ctx, byGUID["candidate"].ID, &top); err == nil {
		t.Fatal("QueueEpisode() error = nil, want forced failure")
	}
	assertQueuedGUIDs(t, store, []string{"queued"})
	candidate, err := store.Episode(ctx, byGUID["candidate"].ID)
	if err != nil || candidate.State != podcast.EpisodeStateInbox || candidate.QueuePosition != nil {
		t.Fatalf("candidate after rollback = %+v, %v", candidate, err)
	}
}

func assertQueuedGUIDs(t *testing.T, store *Store, want []string) {
	t.Helper()
	queued, err := store.QueuedEpisodes(context.Background())
	if err != nil {
		t.Fatalf("QueuedEpisodes() error = %v", err)
	}
	if len(queued) != len(want) {
		t.Fatalf("QueuedEpisodes() = %+v, want GUIDs %v", queued, want)
	}
	for index, episode := range queued {
		if episode.GUID != want[index] || episode.QueuePosition == nil || *episode.QueuePosition != index+1 {
			t.Fatalf("queued[%d] = %+v, want GUID %q at position %d", index, episode, want[index], index+1)
		}
	}
}

func TestMarkEpisodePlayedCompactsQueueWhenIDsDifferFromQueueOrder(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })

	feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	now := formatTime(time.Now())
	for id, position := range []int{3, 2, 1} {
		if _, err := store.db.ExecContext(ctx, `
			INSERT INTO episodes(id, feed_id, guid, state, queue_position, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			id+1, feed.ID, fmt.Sprintf("episode-%d", id+1), podcast.EpisodeStateQueued, position, now, now,
		); err != nil {
			t.Fatalf("insert queued episode %d: %v", id+1, err)
		}
	}

	if err := store.MarkEpisodePlayed(ctx, 3, time.Time{}); err != nil {
		t.Fatalf("MarkEpisodePlayed() error = %v", err)
	}
	queued, err := store.QueuedEpisodes(ctx)
	if err != nil {
		t.Fatalf("QueuedEpisodes() error = %v", err)
	}
	if len(queued) != 2 || queued[0].ID != 2 || queued[0].QueuePosition == nil || *queued[0].QueuePosition != 1 || queued[1].ID != 1 || queued[1].QueuePosition == nil || *queued[1].QueuePosition != 2 {
		t.Fatalf("QueuedEpisodes() positions = %+v", queued)
	}
}

func TestOpenMigratesExistingDatabaseIdempotently(t *testing.T) {
	path := filepath.Join(t.TempDir(), "castdock.db")
	for range 2 {
		store, err := Open(context.Background(), path, discardLogger())
		if err != nil {
			t.Fatalf("Open() error = %v", err)
		}
		if err := store.Close(); err != nil {
			t.Fatalf("Close() error = %v", err)
		}
	}
}

func TestLifecycleMigrationArchivesExistingEpisodes(t *testing.T) {
	path := filepath.Join(t.TempDir(), "castdock.db")
	db, err := sql.Open("sqlite", "file:"+path)
	if err != nil {
		t.Fatalf("sql.Open() error = %v", err)
	}
	initialSchema, err := migrations.Files.ReadFile("001_initial.sql")
	if err != nil {
		t.Fatalf("read initial migration: %v", err)
	}
	if _, err := db.Exec(string(initialSchema)); err != nil {
		t.Fatalf("apply initial migration: %v", err)
	}
	if _, err := db.Exec(`CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)`); err != nil {
		t.Fatalf("create migration table: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO schema_migrations(version, applied_at) VALUES (1, '2026-11-07T08:00:00Z')`); err != nil {
		t.Fatalf("record initial migration: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO feeds(id, url, created_at, updated_at) VALUES (1, 'https://example.com/feed.xml', '2026-11-07T08:00:00Z', '2026-11-07T08:00:00Z')`); err != nil {
		t.Fatalf("insert feed: %v", err)
	}
	if _, err := db.Exec(`INSERT INTO episodes(id, feed_id, guid, title, created_at, updated_at) VALUES (1, 1, 'existing', 'Existing episode', '2026-11-07T08:00:00Z', '2026-11-07T08:00:00Z')`); err != nil {
		t.Fatalf("insert episode: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close pre-migration database: %v", err)
	}

	store, err := Open(context.Background(), path, discardLogger())
	if err != nil {
		t.Fatalf("Open() migration error = %v", err)
	}
	defer store.Close()
	episode, err := store.Episode(context.Background(), 1)
	if err != nil {
		t.Fatalf("Episode() error = %v", err)
	}
	if episode.State != podcast.EpisodeStateArchived || episode.QueuePosition != nil {
		t.Fatalf("migrated episode state = %s, queue position = %v", episode.State, episode.QueuePosition)
	}
}

func TestOpenLogsMigrationProgress(t *testing.T) {
	path := filepath.Join(t.TempDir(), "castdock.db")
	var firstRun bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&firstRun, &slog.HandlerOptions{Level: slog.LevelDebug}))
	store, err := Open(context.Background(), path, logger)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	store.Close()
	for _, expected := range []string{
		`msg="database migration check started"`,
		`msg="applying database migration"`,
		`msg="database migration applied"`,
		`msg="database migrations complete"`,
		`current_version=8`,
		`applied=8`,
	} {
		if !strings.Contains(firstRun.String(), expected) {
			t.Fatalf("first migration log missing %q: %s", expected, firstRun.String())
		}
	}

	var secondRun bytes.Buffer
	logger = slog.New(slog.NewTextHandler(&secondRun, &slog.HandlerOptions{Level: slog.LevelDebug}))
	store, err = Open(context.Background(), path, logger)
	if err != nil {
		t.Fatalf("second Open() error = %v", err)
	}
	store.Close()
	if !strings.Contains(secondRun.String(), `msg="database migration already applied"`) || !strings.Contains(secondRun.String(), `applied=0`) {
		t.Fatalf("second migration log lacks skip summary: %s", secondRun.String())
	}
}

func TestPersistentSessionsSurviveStoreRestart(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "castdock.db")
	secret := "0123456789abcdef0123456789abcdef"

	store, err := Open(ctx, path, discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	manager, err := authn.NewPersistent("listener", "password", secret, time.Hour, store)
	if err != nil {
		t.Fatalf("NewPersistent() error = %v", err)
	}
	token, err := manager.CreateSession(ctx)
	if err != nil {
		t.Fatalf("CreateSession() error = %v", err)
	}
	var rawTokenMatches int
	if err := store.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM auth_sessions WHERE token_hash = ?`, []byte(token)).Scan(&rawTokenMatches); err != nil {
		t.Fatalf("query raw token: %v", err)
	}
	if rawTokenMatches != 0 {
		t.Fatal("raw session token was stored in SQLite")
	}
	if err := store.Close(); err != nil {
		t.Fatalf("close first store: %v", err)
	}

	reopened, err := Open(ctx, path, discardLogger())
	if err != nil {
		t.Fatalf("reopen store: %v", err)
	}
	t.Cleanup(func() { reopened.Close() })
	restartedManager, err := authn.NewPersistent("listener", "password", secret, time.Hour, reopened)
	if err != nil {
		t.Fatalf("restart NewPersistent() error = %v", err)
	}
	valid, err := restartedManager.Valid(ctx, token)
	if err != nil || !valid {
		t.Fatalf("session after restart valid=%v error=%v", valid, err)
	}
	if err := restartedManager.Revoke(ctx, token); err != nil {
		t.Fatalf("Revoke() error = %v", err)
	}
	valid, err = restartedManager.Valid(ctx, token)
	if err != nil || valid {
		t.Fatalf("revoked persistent session valid=%v error=%v", valid, err)
	}
	token, err = restartedManager.CreateSession(ctx)
	if err != nil {
		t.Fatalf("create session before clear: %v", err)
	}
	if err := reopened.ClearSessions(ctx); err != nil {
		t.Fatalf("ClearSessions() error = %v", err)
	}
	valid, err = restartedManager.Valid(ctx, token)
	if err != nil || valid {
		t.Fatalf("session survived ClearSessions(): valid=%v error=%v", valid, err)
	}
}

func TestSearchEpisodesMatchesShowNotesAndRanksTitlesFirst(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	older := time.Date(2026, 11, 1, 8, 0, 0, 0, time.UTC)
	newer := older.Add(48 * time.Hour)
	parsed := podcast.ParsedFeed{Title: "Example", Episodes: []podcast.ParsedEpisode{
		{GUID: "title-match", Title: "Interview with Ada Lovelace", Description: "A conversation", PublishedAt: &older},
		{GUID: "notes-match", Title: "Weekly roundup", Description: "Guests include ada lovelace and others", DescriptionHTML: "<p>Guests include <b>Ada Lovelace</b></p>", PublishedAt: &newer},
		{GUID: "no-match", Title: "Unrelated", Description: "Nothing here", PublishedAt: &newer},
	}}
	if err := store.SaveParsedFeed(ctx, feed.ID, parsed, true); err != nil {
		t.Fatalf("SaveParsedFeed() error = %v", err)
	}

	found, err := store.SearchEpisodes(ctx, "Ada Lovelace", 10, 0)
	if err != nil {
		t.Fatalf("SearchEpisodes() error = %v", err)
	}
	var guids []string
	for _, episode := range found {
		guids = append(guids, episode.GUID)
	}
	// The newer show-notes match ranks below the older title match.
	if strings.Join(guids, ",") != "title-match,notes-match" {
		t.Fatalf("SearchEpisodes() = %v, want title match first, then show-notes match", guids)
	}
	if found, err := store.SearchEpisodes(ctx, "<b>", 10, 0); err != nil || len(found) != 0 {
		t.Fatalf("SearchEpisodes() must not match HTML markup: %+v, %v", found, err)
	}
}

func TestDeleteFeedRemovesAllFeedDataAndCompactsQueue(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })

	removed, _, err := store.AddFeed(ctx, "https://example.com/removed.xml")
	if err != nil {
		t.Fatalf("AddFeed(removed) error = %v", err)
	}
	kept, _, err := store.AddFeed(ctx, "https://example.com/kept.xml")
	if err != nil {
		t.Fatalf("AddFeed(kept) error = %v", err)
	}
	now := formatTime(time.Now())
	// Up Next interleaves both feeds: kept(1), removed(2), kept(3), removed(4).
	for _, row := range []struct {
		id, feedID int64
		position   int
	}{{1, kept.ID, 1}, {2, removed.ID, 2}, {3, kept.ID, 3}, {4, removed.ID, 4}} {
		if _, err := store.db.ExecContext(ctx, `
			INSERT INTO episodes(id, feed_id, guid, state, queue_position, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?)`,
			row.id, row.feedID, fmt.Sprintf("episode-%d", row.id), podcast.EpisodeStateQueued, row.position, now, now,
		); err != nil {
			t.Fatalf("insert queued episode %d: %v", row.id, err)
		}
	}
	if _, err := store.SavePlayback(ctx, playback.State{EpisodeID: 2, Position: 30, Duration: 120, ClientUpdatedAt: time.Now()}); err != nil {
		t.Fatalf("SavePlayback() error = %v", err)
	}
	if _, err := store.db.ExecContext(ctx, `
		INSERT INTO episode_chapters(episode_id, ordinal, start_seconds, title) VALUES (2, 0, 0, 'Intro')`); err != nil {
		t.Fatalf("insert chapter: %v", err)
	}

	if err := store.DeleteFeed(ctx, removed.ID); err != nil {
		t.Fatalf("DeleteFeed() error = %v", err)
	}
	if _, err := store.Feed(ctx, removed.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Feed(removed) error = %v, want ErrNotFound", err)
	}
	for table, query := range map[string]string{
		"episodes":         "SELECT COUNT(*) FROM episodes WHERE feed_id = ?",
		"playback":         "SELECT COUNT(*) FROM playback WHERE episode_id IN (2, 4) AND ? > 0",
		"episode_chapters": "SELECT COUNT(*) FROM episode_chapters WHERE episode_id IN (2, 4) AND ? > 0",
	} {
		var count int
		if err := store.db.QueryRowContext(ctx, query, removed.ID).Scan(&count); err != nil {
			t.Fatalf("count %s: %v", table, err)
		}
		if count != 0 {
			t.Fatalf("%s rows left for removed feed = %d", table, count)
		}
	}
	queued, err := store.QueuedEpisodes(ctx)
	if err != nil {
		t.Fatalf("QueuedEpisodes() error = %v", err)
	}
	if len(queued) != 2 || queued[0].ID != 1 || *queued[0].QueuePosition != 1 || queued[1].ID != 3 || *queued[1].QueuePosition != 2 {
		t.Fatalf("QueuedEpisodes() after delete = %+v", queued)
	}
	if err := store.DeleteFeed(ctx, removed.ID); !errors.Is(err, ErrNotFound) {
		t.Fatalf("second DeleteFeed() error = %v, want ErrNotFound", err)
	}
}

// A browser fires pause immediately before ended, so the completion write
// arrives a millisecond after an ordinary save. Timestamps whose fraction ends
// in zero must still order correctly, or the completion is dropped as stale and
// Up Next never advances.
func TestSavePlaybackCompletionAfterTrailingZeroTimestampAdvancesQueue(t *testing.T) {
	for _, previous := range []time.Time{
		time.Date(2026, 12, 14, 10, 0, 5, 120_000_000, time.UTC),
		time.Date(2026, 12, 14, 10, 0, 5, 0, time.UTC),
	} {
		t.Run(previous.Format(time.RFC3339Nano), func(t *testing.T) {
			ctx := context.Background()
			store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
			if err != nil {
				t.Fatalf("Open() error = %v", err)
			}
			t.Cleanup(func() { store.Close() })
			feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
			if err != nil {
				t.Fatalf("AddFeed() error = %v", err)
			}
			if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{
				Title: "Example podcast",
				Episodes: []podcast.ParsedEpisode{
					{GUID: "current", Title: "Current", EnclosureURL: "https://cdn.example.com/current.mp3"},
					{GUID: "next", Title: "Next", EnclosureURL: "https://cdn.example.com/next.mp3"},
				},
			}, true); err != nil {
				t.Fatalf("SaveParsedFeed() error = %v", err)
			}
			episodes, err := store.EpisodesForFeed(ctx, feed.ID, 10, 0)
			if err != nil {
				t.Fatalf("EpisodesForFeed() error = %v", err)
			}
			ids := map[string]int64{}
			for _, episode := range episodes {
				ids[episode.GUID] = episode.ID
			}
			for _, guid := range []string{"current", "next"} {
				if err := store.SetEpisodeState(ctx, ids[guid], podcast.EpisodeStateQueued); err != nil {
					t.Fatalf("queue %s: %v", guid, err)
				}
			}

			if _, err := store.SavePlayback(ctx, playback.State{
				EpisodeID: ids["current"], Position: 59.9, Duration: 60, ClientUpdatedAt: previous,
			}); err != nil {
				t.Fatalf("pause SavePlayback() error = %v", err)
			}
			advanced, err := store.SavePlayback(ctx, playback.State{
				EpisodeID: ids["current"], Position: 60, Duration: 60, Completed: true,
				ClientUpdatedAt: previous.Add(time.Millisecond),
			})
			if err != nil || !advanced {
				t.Fatalf("completed SavePlayback() = %v, %v; want queue advance", advanced, err)
			}
			completed, err := store.Episode(ctx, ids["current"])
			if err != nil || !completed.Completed || completed.State != podcast.EpisodeStateArchived {
				t.Fatalf("completed episode = %+v, %v", completed, err)
			}
		})
	}
}

func TestFixedWidthTimestampMigrationNormalizesExistingRows(t *testing.T) {
	ctx := context.Background()
	path := filepath.Join(t.TempDir(), "castdock.db")
	store, err := Open(ctx, path, discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{
		Title:    "Example podcast",
		Episodes: []podcast.ParsedEpisode{{GUID: "one", Title: "One", EnclosureURL: "https://cdn.example.com/one.mp3"}},
	}, true); err != nil {
		t.Fatalf("SaveParsedFeed() error = %v", err)
	}
	// Simulate a database written before migration 7 with trimmed fractions.
	for _, statement := range []string{
		`UPDATE feeds SET created_at = '2026-11-07T08:00:00Z', updated_at = '2026-11-07T08:00:00.5Z'`,
		`UPDATE episodes SET published_at = '2026-11-07T08:00:00Z', created_at = '2026-11-07T08:00:00.12Z', updated_at = '2026-11-07T08:00:00.123456789Z', chapters_retry_at = NULL`,
		`INSERT INTO playback(episode_id, position_seconds, duration_seconds, completed, playing, client_updated_at, updated_at)
			SELECT id, 10, 60, 0, 0, '2026-12-14T10:00:05.12Z', '2026-12-14T10:00:05Z' FROM episodes`,
		`DELETE FROM schema_migrations WHERE version = 7`,
	} {
		if _, err := store.db.ExecContext(ctx, statement); err != nil {
			t.Fatalf("prepare legacy rows: %v", err)
		}
	}
	if err := store.Close(); err != nil {
		t.Fatalf("Close() error = %v", err)
	}

	store, err = Open(ctx, path, discardLogger())
	if err != nil {
		t.Fatalf("reopen Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	var values [9]sql.NullString
	if err := store.db.QueryRowContext(ctx, `
		SELECT f.created_at, f.updated_at, e.published_at, e.created_at, e.updated_at, e.chapters_retry_at, p.client_updated_at, p.updated_at, ''
		FROM feeds f JOIN episodes e ON e.feed_id = f.id JOIN playback p ON p.episode_id = e.id`).Scan(
		&values[0], &values[1], &values[2], &values[3], &values[4], &values[5], &values[6], &values[7], &values[8]); err != nil {
		t.Fatalf("read migrated rows: %v", err)
	}
	want := []string{
		"2026-11-07T08:00:00.000000000Z", "2026-11-07T08:00:00.500000000Z",
		"2026-11-07T08:00:00.000000000Z", "2026-11-07T08:00:00.120000000Z", "2026-11-07T08:00:00.123456789Z",
	}
	for i, expected := range want {
		if values[i].String != expected {
			t.Errorf("migrated value %d = %q, want %q", i, values[i].String, expected)
		}
	}
	if values[5].Valid {
		t.Errorf("NULL chapters_retry_at migrated to %q", values[5].String)
	}
	if values[6].String != "2026-12-14T10:00:05.120000000Z" || values[7].String != "2026-12-14T10:00:05.000000000Z" {
		t.Errorf("migrated playback times = %q, %q", values[6].String, values[7].String)
	}

	var episodeID int64
	if err := store.db.QueryRowContext(ctx, `SELECT id FROM episodes`).Scan(&episodeID); err != nil {
		t.Fatalf("read episode id: %v", err)
	}
	if _, err := store.SavePlayback(ctx, playback.State{
		EpisodeID: episodeID, Position: 60, Duration: 60, Completed: true,
		ClientUpdatedAt: time.Date(2026, 12, 14, 10, 0, 5, 121_000_000, time.UTC),
	}); err != nil {
		t.Fatalf("SavePlayback() error = %v", err)
	}
	episode, err := store.Episode(ctx, episodeID)
	if err != nil || !episode.Completed {
		t.Fatalf("newer write after migration was rejected: %+v, %v", episode, err)
	}
}

func TestFutureDatedEpisodeDoesNotSendNewEpisodesToTheArchive(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	now := time.Now().UTC()
	at := func(value time.Time) *time.Time { return &value }
	first := podcast.ParsedEpisode{GUID: "first", Title: "First", PublishedAt: at(now.AddDate(0, 0, -30))}
	// A publisher's typo or a scheduled release: dated a year ahead.
	future := podcast.ParsedEpisode{GUID: "future", Title: "Dated next year", PublishedAt: at(now.AddDate(1, 0, 0))}
	saves := []struct {
		initial  bool
		episodes []podcast.ParsedEpisode
	}{
		{true, []podcast.ParsedEpisode{first}},
		{false, []podcast.ParsedEpisode{first, future}},
		{false, []podcast.ParsedEpisode{
			first, future,
			{GUID: "fresh", Title: "Published an hour ago", PublishedAt: at(now.Add(-time.Hour))},
			{GUID: "old", Title: "Two months old", PublishedAt: at(now.AddDate(0, 0, -60))},
		}},
	}
	for index, save := range saves {
		if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{Title: "Example", Episodes: save.episodes}, save.initial); err != nil {
			t.Fatalf("SaveParsedFeed() %d error = %v", index, err)
		}
	}
	episodes, err := store.EpisodesForFeed(ctx, feed.ID, 10, 0)
	if err != nil {
		t.Fatalf("EpisodesForFeed() error = %v", err)
	}
	got := map[string]podcast.EpisodeState{}
	for _, episode := range episodes {
		got[episode.GUID] = episode.State
	}
	want := map[string]podcast.EpisodeState{
		"first":  podcast.EpisodeStateArchived,
		"future": podcast.EpisodeStateInbox,
		"fresh":  podcast.EpisodeStateInbox,
		"old":    podcast.EpisodeStateArchived,
	}
	for guid, state := range want {
		if got[guid] != state {
			t.Errorf("episode %q state = %q, want %q", guid, got[guid], state)
		}
	}
}

func TestSavePlaybackForAMissingEpisodeReportsNotFound(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })

	_, err = store.SavePlayback(ctx, playback.State{EpisodeID: 4242, Position: 12, Duration: 60, Playing: true, ClientUpdatedAt: time.Now()})

	if !errors.Is(err, ErrNotFound) {
		t.Fatalf("SavePlayback() error = %v, want ErrNotFound", err)
	}
}

func TestArchiveSearchMatchesWildcardCharactersLiterally(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	published := time.Date(2026, 11, 1, 8, 0, 0, 0, time.UTC)
	parsed := podcast.ParsedFeed{Title: "Example", Episodes: []podcast.ParsedEpisode{
		{GUID: "alpha", Title: "Alpha release", PublishedAt: &published},
		{GUID: "percent", Title: "Up 100% this year", PublishedAt: &published},
		{GUID: "underscore", Title: "The snake_case debate", PublishedAt: &published},
		{GUID: "backslash", Title: `Paths like C:\Users`, PublishedAt: &published},
	}}
	// An initial refresh stores the whole history as archived.
	if err := store.SaveParsedFeed(ctx, feed.ID, parsed, true); err != nil {
		t.Fatalf("SaveParsedFeed() error = %v", err)
	}
	for search, want := range map[string]string{
		"%":       "percent",
		"_":       "underscore",
		"A_pha":   "",
		"100%":    "percent",
		`C:\U`:    "backslash",
		"alpha":   "alpha",
		"Example": "alpha,backslash,percent,underscore",
		"":        "alpha,backslash,percent,underscore",
	} {
		found, err := store.EpisodesByState(ctx, podcast.EpisodeStateArchived, search, 10, 0)
		if err != nil {
			t.Fatalf("EpisodesByState(%q) error = %v", search, err)
		}
		guids := []string{}
		for _, episode := range found {
			guids = append(guids, episode.GUID)
		}
		sort.Strings(guids)
		if got := strings.Join(guids, ","); got != want {
			t.Errorf("EpisodesByState(%q) = %q, want %q", search, got, want)
		}
	}
}

// playbackRow reads what a later save is compared with.
func playbackRow(t *testing.T, store *Store, episodeID int64) (position float64, completed bool, clientUpdatedAt time.Time) {
	t.Helper()
	var stamp string
	if err := store.db.QueryRow(`SELECT position_seconds, completed, client_updated_at FROM playback WHERE episode_id = ?`, episodeID).
		Scan(&position, &completed, &stamp); err != nil {
		t.Fatalf("playback row: %v", err)
	}
	return position, completed, parseTime(stamp)
}

func openStoreWithOneEpisode(t *testing.T) (*Store, int64) {
	t.Helper()
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	parsed := podcast.ParsedFeed{Title: "Example", Episodes: []podcast.ParsedEpisode{
		{GUID: "one", Title: "One", EnclosureURL: "https://cdn.example.com/one.mp3", DurationSeconds: 600},
	}}
	if err := store.SaveParsedFeed(ctx, feed.ID, parsed, true); err != nil {
		t.Fatalf("SaveParsedFeed() error = %v", err)
	}
	var id int64
	if err := store.db.QueryRow(`SELECT id FROM episodes WHERE guid = 'one'`).Scan(&id); err != nil {
		t.Fatalf("episode id: %v", err)
	}
	return store, id
}

// "Mark as played" without a client timestamp stamps the server's clock. A
// device whose clock runs behind must still be able to listen again.
func TestRequeuedPlayedEpisodeAcceptsSavesFromASlowClock(t *testing.T) {
	ctx := context.Background()
	store, id := openStoreWithOneEpisode(t)
	if err := store.MarkEpisodePlayed(ctx, id, time.Time{}); err != nil {
		t.Fatalf("MarkEpisodePlayed() error = %v", err)
	}
	if err := store.QueueEpisode(ctx, id, nil); err != nil {
		t.Fatalf("QueueEpisode() error = %v", err)
	}
	slowClock := time.Now().Add(-30 * time.Second)
	if _, err := store.SavePlayback(ctx, playback.State{EpisodeID: id, Position: 12, Duration: 600, Playing: true, ClientUpdatedAt: slowClock}); err != nil {
		t.Fatalf("SavePlayback() error = %v", err)
	}
	position, completed, _ := playbackRow(t, store, id)
	if position != 12 || completed {
		t.Fatalf("playback after re-queue = position %v, completed %v; the slow device's save was ignored", position, completed)
	}
}

func TestMarkEpisodePlayedUsesTheClientTimestamp(t *testing.T) {
	ctx := context.Background()
	store, id := openStoreWithOneEpisode(t)
	// This device's clock runs five minutes ahead of the server.
	pressedPlayed := time.Now().Add(5 * time.Minute).UTC().Truncate(time.Microsecond)
	if err := store.MarkEpisodePlayed(ctx, id, pressedPlayed); err != nil {
		t.Fatalf("MarkEpisodePlayed() error = %v", err)
	}
	if _, _, stamp := playbackRow(t, store, id); !stamp.Equal(pressedPlayed) {
		t.Fatalf("client_updated_at = %s, want the client's %s", stamp, pressedPlayed)
	}

	// A save the device sent just before "Played" arrives after it: it must
	// not bring the episode back as unfinished and playing.
	stray := playback.State{EpisodeID: id, Position: 240, Duration: 600, Playing: true, ClientUpdatedAt: pressedPlayed.Add(-2 * time.Second)}
	if _, err := store.SavePlayback(ctx, stray); err != nil {
		t.Fatalf("SavePlayback(stray) error = %v", err)
	}
	if position, completed, _ := playbackRow(t, store, id); !completed || position != 600 {
		t.Fatalf("stray save won: position %v, completed %v", position, completed)
	}

	// Listening again on that device afterwards is newer and is stored.
	replay := playback.State{EpisodeID: id, Position: 5, Duration: 600, Playing: true, ClientUpdatedAt: pressedPlayed.Add(10 * time.Second)}
	if _, err := store.SavePlayback(ctx, replay); err != nil {
		t.Fatalf("SavePlayback(replay) error = %v", err)
	}
	if position, completed, _ := playbackRow(t, store, id); completed || position != 5 {
		t.Fatalf("replay save lost: position %v, completed %v", position, completed)
	}
}
