package syndication

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
)

type importRepository struct {
	mu         sync.Mutex
	feeds      map[string]podcast.Feed
	addErr     error
	markErrors int
}

func (r *importRepository) AddFeed(_ context.Context, rawURL string) (podcast.Feed, bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.addErr != nil {
		return podcast.Feed{}, false, r.addErr
	}
	if r.feeds == nil {
		r.feeds = make(map[string]podcast.Feed)
	}
	feed := podcast.Feed{ID: int64(len(r.feeds) + 1), URL: rawURL}
	r.feeds[rawURL] = feed
	return feed, true, nil
}
func (r *importRepository) Feed(_ context.Context, id int64) (podcast.Feed, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for _, feed := range r.feeds {
		if feed.ID == id {
			return feed, nil
		}
	}
	return podcast.Feed{}, errors.New("not found")
}
func (r *importRepository) ListFeeds(context.Context) ([]podcast.Feed, error) { return nil, nil }
func (r *importRepository) SaveParsedFeed(context.Context, int64, podcast.ParsedFeed, bool) error {
	return nil
}
func (r *importRepository) MarkFeedError(context.Context, int64, error) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.markErrors++
	return nil
}
func (r *importRepository) MarkFeedNotModified(context.Context, int64, string, string) error {
	return nil
}

func TestStartImportShutdownCancelsRemainingFetchesWithoutRecordingErrors(t *testing.T) {
	fetchStarted := make(chan struct{}, 4)
	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fetchStarted <- struct{}{}
		<-r.Context().Done()
	}))
	defer feedServer.Close()

	appContext, cancel := context.WithCancel(context.Background())
	defer cancel()
	repository := &importRepository{}
	service := NewService(appContext, repository, NewFetcher(5*time.Second, 1<<20, true), slog.New(slog.NewTextHandler(io.Discard, nil)), 1)
	urls := []string{feedServer.URL + "/one", feedServer.URL + "/two", feedServer.URL + "/three"}
	accepted, err := service.StartImport(urls)
	if err != nil || accepted.State != ImportRunning || accepted.Imported != 3 || accepted.Processed != 0 {
		t.Fatalf("StartImport() = %+v, %v", accepted, err)
	}
	if _, err := service.StartImport(urls); !errors.Is(err, ErrImportInProgress) {
		t.Fatalf("second StartImport() error = %v, want ErrImportInProgress", err)
	}
	select {
	case <-fetchStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("first fetch did not start")
	}

	cancel()
	service.WaitForRefreshes()
	final, ok := service.ImportStatus()
	if !ok || final.State != ImportCanceled || final.Processed != final.Total || final.Canceled != 3 || final.Failed != 0 || final.FinishedAt == nil {
		t.Fatalf("final import = %+v", final)
	}
	if repository.markErrors != 0 {
		t.Fatalf("recorded %d feed errors for a canceled import", repository.markErrors)
	}
	if _, err := service.StartImport(urls); !errors.Is(err, ErrShuttingDown) {
		t.Fatalf("StartImport() after shutdown error = %v, want ErrShuttingDown", err)
	}
}

func TestStartImportCapsFailureDetailsButKeepsExactCounts(t *testing.T) {
	repository := &importRepository{addErr: errors.New("database is locked")}
	service := NewService(context.Background(), repository, NewFetcher(time.Second, 1<<20, true), slog.New(slog.NewTextHandler(io.Discard, nil)), 2)
	urls := make([]string, maxImportFailures+7)
	for index := range urls {
		urls[index] = fmt.Sprintf("https://example.com/%d.xml", index)
	}
	if _, err := service.StartImport(urls); err != nil {
		t.Fatalf("StartImport() error = %v", err)
	}
	service.WaitForRefreshes()
	final, _ := service.ImportStatus()
	if final.State != ImportCompleted || final.Failed != len(urls) || len(final.Failures) != maxImportFailures || final.FailuresOmitted != 7 || final.Processed != len(urls) {
		t.Fatalf("final import = state %s failed %d details %d omitted %d processed %d", final.State, final.Failed, len(final.Failures), final.FailuresOmitted, final.Processed)
	}
	if final.Failures[0].URL != urls[0] || final.Failures[0].Message != "database is locked" {
		t.Fatalf("first failure = %+v", final.Failures[0])
	}
}
