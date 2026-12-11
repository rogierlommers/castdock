package storage

import (
	"context"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
)

func openChapterTestStore(t *testing.T) (*Store, podcast.Feed) {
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
	return store, feed
}

func episodeIDByGUID(t *testing.T, store *Store, guid string) int64 {
	t.Helper()
	var id int64
	if err := store.db.QueryRow(`SELECT id FROM episodes WHERE guid = ?`, guid).Scan(&id); err != nil {
		t.Fatalf("episode %q: %v", guid, err)
	}
	return id
}

func TestSaveParsedFeedStoresInlineChaptersAndKeepsLookupState(t *testing.T) {
	ctx := context.Background()
	store, feed := openChapterTestStore(t)
	parsed := podcast.ParsedFeed{Title: "Show", Episodes: []podcast.ParsedEpisode{
		{GUID: "psc", EnclosureURL: "https://cdn.example.com/psc.mp3", Chapters: []podcast.Chapter{
			{StartSeconds: 300, Title: "Second"},
			{StartSeconds: 0, Title: "First", URL: "javascript:alert(1)"},
		}},
		{GUID: "json", EnclosureURL: "https://cdn.example.com/json.mp3", ChaptersURL: "https://example.com/json.json"},
	}}
	if err := store.SaveParsedFeed(ctx, feed.ID, parsed, false); err != nil {
		t.Fatalf("SaveParsedFeed() error = %v", err)
	}

	pscID := episodeIDByGUID(t, store, "psc")
	chapters, err := store.EpisodeChapters(ctx, pscID)
	if err != nil {
		t.Fatalf("EpisodeChapters() error = %v", err)
	}
	if chapters.Status != podcast.ChapterStatusFetched || chapters.Source != podcast.ChapterSourcePSC || len(chapters.Chapters) != 2 {
		t.Fatalf("PSC chapters = %+v", chapters)
	}
	if chapters.Chapters[0].Title != "First" || chapters.Chapters[0].URL != "" || chapters.Chapters[1].StartSeconds != 300 {
		t.Fatalf("PSC chapters not normalized: %+v", chapters.Chapters)
	}

	jsonID := episodeIDByGUID(t, store, "json")
	target, err := store.ChapterTarget(ctx, jsonID)
	if err != nil || target.ChaptersURL != "https://example.com/json.json" || target.Status != podcast.ChapterStatusPending {
		t.Fatalf("ChapterTarget() = %+v, %v", target, err)
	}
	end := 60.0
	stored, err := store.SaveEpisodeChapters(ctx, target, podcast.ChapterSourceJSON, []podcast.Chapter{{StartSeconds: 0, EndSeconds: &end, Title: "Only"}})
	if err != nil || !stored {
		t.Fatalf("SaveEpisodeChapters() = %v, %v", stored, err)
	}

	// An unchanged refresh keeps the fetched JSON chapters.
	if err := store.SaveParsedFeed(ctx, feed.ID, parsed, false); err != nil {
		t.Fatalf("second SaveParsedFeed() error = %v", err)
	}
	chapters, err = store.EpisodeChapters(ctx, jsonID)
	if err != nil || chapters.Status != podcast.ChapterStatusFetched || len(chapters.Chapters) != 1 || *chapters.Chapters[0].EndSeconds != 60 {
		t.Fatalf("JSON chapters after refresh = %+v, %v", chapters, err)
	}

	// A new chapters document invalidates the lookup; the old rows remain
	// until a new lookup replaces them.
	parsed.Episodes[1].ChaptersURL = "https://example.com/json-v2.json"
	if err := store.SaveParsedFeed(ctx, feed.ID, parsed, false); err != nil {
		t.Fatalf("third SaveParsedFeed() error = %v", err)
	}
	chapters, err = store.EpisodeChapters(ctx, jsonID)
	if err != nil || chapters.Status != podcast.ChapterStatusPending || len(chapters.Chapters) != 1 {
		t.Fatalf("JSON chapters after URL change = %+v, %v", chapters, err)
	}

	// A lookup that started before the change must not be stored.
	stored, err = store.SaveEpisodeChapters(ctx, target, podcast.ChapterSourceJSON, nil)
	if err != nil || stored {
		t.Fatalf("stale SaveEpisodeChapters() = %v, %v", stored, err)
	}

	// A feed that drops inline chapters makes the episode pending again.
	parsed.Episodes[0].Chapters = nil
	if err := store.SaveParsedFeed(ctx, feed.ID, parsed, false); err != nil {
		t.Fatalf("fourth SaveParsedFeed() error = %v", err)
	}
	if chapters, _ := store.EpisodeChapters(ctx, pscID); chapters.Status != podcast.ChapterStatusPending {
		t.Fatalf("PSC status after removal = %q", chapters.Status)
	}
}

func TestPendingChapterTargetsSkipsArchivedAndRetryingEpisodes(t *testing.T) {
	ctx := context.Background()
	store, feed := openChapterTestStore(t)
	if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{Episodes: []podcast.ParsedEpisode{
		{GUID: "history", EnclosureURL: "https://cdn.example.com/history.mp3"},
	}}, true); err != nil {
		t.Fatalf("initial SaveParsedFeed() error = %v", err)
	}
	if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{Episodes: []podcast.ParsedEpisode{
		{GUID: "history", EnclosureURL: "https://cdn.example.com/history.mp3"},
		{GUID: "inbox", EnclosureURL: "https://cdn.example.com/inbox.mp3"},
		{GUID: "queued", EnclosureURL: "https://cdn.example.com/queued.mp3"},
	}}, false); err != nil {
		t.Fatalf("SaveParsedFeed() error = %v", err)
	}
	queuedID := episodeIDByGUID(t, store, "queued")
	if err := store.QueueEpisode(ctx, queuedID, nil); err != nil {
		t.Fatalf("QueueEpisode() error = %v", err)
	}

	now := time.Now()
	targets, err := store.PendingChapterTargets(ctx, now, 10)
	if err != nil {
		t.Fatalf("PendingChapterTargets() error = %v", err)
	}
	if len(targets) != 2 || targets[0].EpisodeID != queuedID || targets[1].EpisodeID != episodeIDByGUID(t, store, "inbox") {
		t.Fatalf("PendingChapterTargets() = %+v", targets)
	}

	retryAt := now.Add(time.Hour)
	if err := store.MarkChapterLookupFailed(ctx, targets[0], errors.New("boom"), &retryAt); err != nil {
		t.Fatalf("MarkChapterLookupFailed() error = %v", err)
	}
	targets, err = store.PendingChapterTargets(ctx, now, 10)
	if err != nil || len(targets) != 1 {
		t.Fatalf("PendingChapterTargets() after retry = %+v, %v", targets, err)
	}
	retrying, err := store.ChapterTarget(ctx, queuedID)
	if err != nil || retrying.Attempts != 1 || retrying.LookupDue(now) || !retrying.LookupDue(retryAt) {
		t.Fatalf("retrying target = %+v, %v", retrying, err)
	}

	if err := store.MarkChapterLookupFailed(ctx, retrying, errors.New("boom"), nil); err != nil {
		t.Fatalf("final MarkChapterLookupFailed() error = %v", err)
	}
	if chapters, err := store.EpisodeChapters(ctx, queuedID); err != nil || chapters.Status != podcast.ChapterStatusFailed {
		t.Fatalf("EpisodeChapters() after final failure = %+v, %v", chapters, err)
	}
	if _, err := store.EpisodeChapters(ctx, 9999); !errors.Is(err, ErrNotFound) {
		t.Fatalf("EpisodeChapters(missing) error = %v", err)
	}
}
