package syndication

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
)

type fakeChapterRepository struct {
	mu       sync.Mutex
	targets  map[int64]podcast.ChapterTarget
	pending  []int64
	saved    map[int64][]podcast.Chapter
	failures map[int64][]*time.Time
}

func newFakeChapterRepository(targets ...podcast.ChapterTarget) *fakeChapterRepository {
	repository := &fakeChapterRepository{targets: map[int64]podcast.ChapterTarget{}, saved: map[int64][]podcast.Chapter{}, failures: map[int64][]*time.Time{}}
	for _, target := range targets {
		repository.targets[target.EpisodeID] = target
	}
	return repository
}

func (f *fakeChapterRepository) ChapterTarget(_ context.Context, id int64) (podcast.ChapterTarget, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	target, ok := f.targets[id]
	if !ok {
		return podcast.ChapterTarget{}, errors.New("not found")
	}
	return target, nil
}

func (f *fakeChapterRepository) PendingChapterTargets(_ context.Context, now time.Time, limit int) ([]podcast.ChapterTarget, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var targets []podcast.ChapterTarget
	for _, id := range f.pending {
		if target := f.targets[id]; target.LookupDue(now) && len(targets) < limit {
			targets = append(targets, target)
		}
	}
	return targets, nil
}

func (f *fakeChapterRepository) SaveEpisodeChapters(_ context.Context, target podcast.ChapterTarget, _ podcast.ChapterSource, chapters []podcast.Chapter) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.saved[target.EpisodeID] = chapters
	target.Status = podcast.ChapterStatusFetched
	f.targets[target.EpisodeID] = target
	return true, nil
}

func (f *fakeChapterRepository) MarkChapterLookupFailed(_ context.Context, target podcast.ChapterTarget, _ error, retryAt *time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.failures[target.EpisodeID] = append(f.failures[target.EpisodeID], retryAt)
	target.Attempts++
	target.RetryAt = retryAt
	if retryAt == nil {
		target.Status = podcast.ChapterStatusFailed
	}
	f.targets[target.EpisodeID] = target
	return nil
}

type fakeChapterFetcher struct {
	mu    sync.Mutex
	calls []int64
	err   error
	block chan struct{}
}

func (f *fakeChapterFetcher) FetchChapters(ctx context.Context, target podcast.ChapterTarget) (podcast.ChapterSource, []podcast.Chapter, error) {
	f.mu.Lock()
	f.calls = append(f.calls, target.EpisodeID)
	f.mu.Unlock()
	if f.block != nil {
		select {
		case <-f.block:
		case <-ctx.Done():
			return podcast.ChapterSourceNone, nil, ctx.Err()
		}
	}
	if f.err != nil {
		return podcast.ChapterSourceNone, nil, f.err
	}
	return podcast.ChapterSourceID3, []podcast.Chapter{{Title: "Intro"}}, nil
}

func pendingTarget(id int64) podcast.ChapterTarget {
	return podcast.ChapterTarget{EpisodeID: id, EnclosureURL: "https://example.com/a.mp3", Status: podcast.ChapterStatusPending}
}

func newTestChapterService(ctx context.Context, repository *fakeChapterRepository, fetcher *fakeChapterFetcher) *ChapterService {
	return NewChapterService(ctx, repository, fetcher, slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func TestChapterServiceLooksUpRequestedAndPendingEpisodes(t *testing.T) {
	archived := podcast.ChapterTarget{EpisodeID: 3, Status: podcast.ChapterStatusFetched}
	repository := newFakeChapterRepository(pendingTarget(1), pendingTarget(2), archived)
	repository.pending = []int64{1}
	fetcher := &fakeChapterFetcher{}
	service := newTestChapterService(context.Background(), repository, fetcher)

	service.Request(2)
	service.Request(3) // already resolved: skipped
	service.Request(404)
	service.drain(context.Background())

	if len(fetcher.calls) != 2 || fetcher.calls[0] != 2 || fetcher.calls[1] != 1 {
		t.Fatalf("lookups = %v, want requested episode 2 before pending episode 1", fetcher.calls)
	}
	if len(repository.saved[1]) != 1 || len(repository.saved[2]) != 1 {
		t.Fatalf("saved = %+v", repository.saved)
	}
}

func TestChapterServiceRetriesWithBackoffThenFails(t *testing.T) {
	repository := newFakeChapterRepository(pendingTarget(1))
	repository.pending = []int64{1}
	fetcher := &fakeChapterFetcher{err: errors.New("HTTP 503")}
	service := newTestChapterService(context.Background(), repository, fetcher)
	now := time.Date(2026, 12, 11, 12, 0, 0, 0, time.UTC)
	service.now = func() time.Time { return now }

	for attempt := range maxChapterAttempts {
		service.drain(context.Background())
		if got := len(fetcher.calls); got != attempt+1 {
			t.Fatalf("after drain %d: lookups = %d", attempt+1, got)
		}
		service.drain(context.Background()) // not due yet: no new lookup
		if got := len(fetcher.calls); got != attempt+1 {
			t.Fatalf("lookup ran before its retry time: %d", got)
		}
		now = now.Add(3 * time.Hour)
	}
	failures := repository.failures[1]
	if len(failures) != maxChapterAttempts || failures[0] == nil || failures[1] == nil || failures[2] != nil {
		t.Fatalf("failures = %v", failures)
	}
	if status := repository.targets[1].Status; status != podcast.ChapterStatusFailed {
		t.Fatalf("status = %q", status)
	}
}

func TestChapterServiceStopsOnCancellationWithoutRecordingFailure(t *testing.T) {
	repository := newFakeChapterRepository(pendingTarget(1))
	repository.pending = []int64{1}
	fetcher := &fakeChapterFetcher{block: make(chan struct{})}
	ctx, cancel := context.WithCancel(context.Background())
	service := newTestChapterService(ctx, repository, fetcher)
	service.Start()

	deadline := time.Now().Add(2 * time.Second)
	for {
		fetcher.mu.Lock()
		started := len(fetcher.calls) > 0
		fetcher.mu.Unlock()
		if started {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("lookup did not start")
		}
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	service.Wait()
	if len(repository.failures[1]) != 0 || len(repository.saved) != 0 {
		t.Fatalf("canceled lookup recorded: failures=%v saved=%v", repository.failures, repository.saved)
	}
}
