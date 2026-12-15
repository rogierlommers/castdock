package storage

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/traffic"
)

func TestLibraryStatisticsReportsListeningTriviaChaptersAndFormats(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer store.Close()
	now := time.Now().UTC()
	stamp := formatTime(now)
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := store.db.ExecContext(ctx, query, args...); err != nil {
			t.Fatalf("exec %q: %v", query, err)
		}
	}
	exec(`INSERT INTO feeds (id, url, title, created_at, updated_at) VALUES (1, 'https://a.example/feed', 'Busy Show', ?, ?)`, stamp, stamp)
	exec(`INSERT INTO feeds (id, url, title, last_error, created_at, updated_at) VALUES (2, 'https://b.example/feed', 'Quiet Show', 'boom', ?, ?)`, stamp, stamp)
	episode := func(id, feed int, published time.Time, duration int, state, enclosureType, chapterStatus, chapterSource string) {
		t.Helper()
		exec(`INSERT INTO episodes (id, feed_id, guid, title, published_at, duration_seconds, enclosure_type, state, chapters_status, chapters_source, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, feed, "guid", "Episode", formatTime(published), duration, enclosureType, state, chapterStatus, chapterSource, stamp, stamp)
		exec(`UPDATE episodes SET guid = 'g' || id, title = 'Episode ' || id WHERE id = ?`, id)
	}
	episode(1, 1, now.Add(-24*time.Hour), 3600, "inbox", "audio/mpeg", "fetched", "psc")
	episode(2, 1, now.Add(-48*time.Hour), 1800, "queued", "audio/mpeg", "fetched", "id3")
	episode(3, 1, now.Add(-400*24*time.Hour), 7200, "archived", "audio/x-m4a", "none", "")
	episode(4, 2, now.Add(-200*24*time.Hour), 600, "archived", "", "pending", "")
	exec(`UPDATE episodes SET queue_position = 1 WHERE id = 2`)
	exec(`INSERT INTO playback (episode_id, position_seconds, duration_seconds, completed, client_updated_at, updated_at) VALUES (1, 600, 3600, 0, ?, ?)`, stamp, stamp)
	exec(`INSERT INTO playback (episode_id, position_seconds, duration_seconds, completed, client_updated_at, updated_at) VALUES (3, 7200, 7200, 1, ?, ?)`, stamp, stamp)

	statistics, err := store.LibraryStatistics(ctx)
	if err != nil {
		t.Fatalf("LibraryStatistics() error = %v", err)
	}
	listening := statistics.Listening
	if listening.ListenedSeconds != 7800 || listening.LibrarySeconds != 13200 || listening.InboxRemainingSeconds != 3000 ||
		listening.QueueRemainingSeconds != 1800 || listening.AverageEpisodeSeconds != 3300 {
		t.Fatalf("listening = %+v", listening)
	}
	if listening.LongestEpisode == nil || listening.LongestEpisode.EpisodeID != 3 || listening.LongestEpisode.FeedTitle != "Busy Show" {
		t.Fatalf("longest = %+v", listening.LongestEpisode)
	}
	trivia := statistics.Trivia
	if trivia.OldestEpisode == nil || trivia.OldestEpisode.EpisodeID != 3 || trivia.NewestEpisode == nil || trivia.NewestEpisode.EpisodeID != 1 {
		t.Fatalf("oldest/newest = %+v / %+v", trivia.OldestEpisode, trivia.NewestEpisode)
	}
	if trivia.BusiestFeed == nil || trivia.BusiestFeed.Title != "Busy Show" || trivia.BusiestFeed.EpisodeCount != 3 {
		t.Fatalf("busiest = %+v", trivia.BusiestFeed)
	}
	if trivia.EpisodesLast30Days != 2 || trivia.StaleFeedCount != 1 || trivia.FailingFeedCount != 1 || trivia.AverageEpisodesPerFeed != 2 {
		t.Fatalf("trivia = %+v", trivia)
	}
	if statistics.ChapterSources[podcast.ChapterSourcePSC] != 1 || statistics.ChapterSources[podcast.ChapterSourceID3] != 1 ||
		statistics.ChapterStatuses["none"] != 1 || statistics.ChapterStatuses["pending"] != 1 {
		t.Fatalf("chapters = %+v / %+v", statistics.ChapterSources, statistics.ChapterStatuses)
	}
	want := []podcast.FormatCount{{Type: "audio/mpeg", Count: 2}, {Type: "audio/x-m4a", Count: 1}, {Type: "unknown", Count: 1}}
	if len(statistics.Formats) != len(want) {
		t.Fatalf("formats = %+v", statistics.Formats)
	}
	for index := range want {
		if statistics.Formats[index] != want[index] {
			t.Fatalf("formats = %+v", statistics.Formats)
		}
	}

	internals, err := store.DatabaseInternals(ctx)
	if err != nil || internals.PageSize <= 0 || internals.PageCount <= 0 || internals.SQLiteVersion == "" || internals.JournalMode == "" {
		t.Fatalf("DatabaseInternals() = %+v, %v", internals, err)
	}
}

func TestLibraryStatisticsOnEmptyLibrary(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer store.Close()
	statistics, err := store.LibraryStatistics(ctx)
	if err != nil {
		t.Fatalf("LibraryStatistics() error = %v", err)
	}
	if statistics.Listening.LongestEpisode != nil || statistics.Trivia.BusiestFeed != nil || statistics.Trivia.OldestEpisode != nil || len(statistics.Formats) != 0 {
		t.Fatalf("empty statistics = %+v", statistics)
	}
}

func TestTrafficBucketsAccumulateAndPrune(t *testing.T) {
	ctx := context.Background()
	store, err := Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), discardLogger())
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	defer store.Close()
	hour := time.Date(2026, 12, 15, 10, 0, 0, 0, time.UTC)
	bucket := traffic.Bucket{Hour: hour, Direction: traffic.Client, Category: "Home synchronized", Client: "ios", Requests: 2, Errors: 1, BytesIn: 10, BytesOut: 2000, DurationMillis: 30}
	old := traffic.Bucket{Hour: hour.Add(-40 * 24 * time.Hour), Direction: traffic.Upstream, Category: "Feed refresh", Requests: 1, BytesIn: 5}
	for range 2 {
		if err := store.AddTrafficBuckets(ctx, []traffic.Bucket{bucket, old}); err != nil {
			t.Fatalf("AddTrafficBuckets() error = %v", err)
		}
	}
	buckets, err := store.TrafficBuckets(ctx, hour.Add(-time.Hour))
	if err != nil || len(buckets) != 1 {
		t.Fatalf("TrafficBuckets() = %+v, %v", buckets, err)
	}
	got := buckets[0]
	if !got.Hour.Equal(hour) || got.Direction != traffic.Client || got.Client != "ios" || got.Requests != 4 || got.Errors != 2 || got.BytesIn != 20 || got.BytesOut != 4000 || got.DurationMillis != 60 {
		t.Fatalf("bucket = %+v", got)
	}
	if err := store.PruneTraffic(ctx, hour.Add(-31*24*time.Hour)); err != nil {
		t.Fatalf("PruneTraffic() error = %v", err)
	}
	all, err := store.TrafficBuckets(ctx, time.Time{})
	if err != nil || len(all) != 1 {
		t.Fatalf("after prune = %+v, %v", all, err)
	}
}
