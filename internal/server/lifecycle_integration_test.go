package server

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"strings"
	"testing"

	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/storage"
)

func TestInboxArchiveAndQueueWorkflow(t *testing.T) {
	ctx := context.Background()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store, err := storage.Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), logger)
	if err != nil {
		t.Fatalf("storage.Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/feed.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{Title: "Example podcast", Episodes: []podcast.ParsedEpisode{{GUID: "old", Title: "Old episode"}}}, true); err != nil {
		t.Fatalf("initial SaveParsedFeed() error = %v", err)
	}
	if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{Title: "Example podcast", Episodes: []podcast.ParsedEpisode{{GUID: "old", Title: "Old episode"}, {GUID: "new", Title: "New episode"}}}, false); err != nil {
		t.Fatalf("later SaveParsedFeed() error = %v", err)
	}
	server, err := New(store, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}

	inbox := performRequest(server, http.MethodGet, "http://castdock.test/api/home", "", "")
	if inbox.Code != http.StatusOK || !strings.Contains(inbox.Body.String(), "New episode") || strings.Contains(inbox.Body.String(), "Old episode") {
		t.Fatalf("unexpected inbox: status=%d body=%s", inbox.Code, inbox.Body.String())
	}
	archive := performRequest(server, http.MethodGet, "http://castdock.test/api/episodes/archive?q=Old", "", "")
	if archive.Code != http.StatusOK || !strings.Contains(archive.Body.String(), "Old episode") {
		t.Fatalf("unexpected archive: status=%d body=%s", archive.Code, archive.Body.String())
	}
	episodes, err := store.EpisodesByState(ctx, podcast.EpisodeStateInbox, "", 10, 0)
	if err != nil || len(episodes) != 1 {
		t.Fatalf("EpisodesByState() = %+v, %v", episodes, err)
	}
	queue := performRequest(server, http.MethodPost, "http://castdock.test/api/episodes/"+strconv.FormatInt(episodes[0].ID, 10)+"/queue", "", "http://castdock.test")
	if queue.Code != http.StatusNoContent {
		t.Fatalf("queue status=%d body=%s", queue.Code, queue.Body.String())
	}
	upNext := performRequest(server, http.MethodGet, "http://castdock.test/api/home", "", "")
	if upNext.Code != http.StatusOK || !strings.Contains(upNext.Body.String(), "New episode") {
		t.Fatalf("unexpected queue: status=%d body=%s", upNext.Code, upNext.Body.String())
	}
}

func TestQueuePlacementHandlerIsAtomicAndKeepsContiguousOrder(t *testing.T) {
	ctx := context.Background()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store, err := storage.Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), logger)
	if err != nil {
		t.Fatalf("storage.Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	feed, _, err := store.AddFeed(ctx, "https://example.com/placement.xml")
	if err != nil {
		t.Fatalf("AddFeed() error = %v", err)
	}
	if err := store.SaveParsedFeed(ctx, feed.ID, podcast.ParsedFeed{Title: "Placement", Episodes: []podcast.ParsedEpisode{
		{GUID: "one", Title: "One"}, {GUID: "two", Title: "Two"}, {GUID: "three", Title: "Three"},
	}}, false); err != nil {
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
		t.Fatalf("queue initial episode: %v", err)
	}
	server, err := New(store, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	top := performRequest(server, http.MethodPost, "http://castdock.test/api/episodes/"+strconv.FormatInt(byGUID["two"].ID, 10)+"/queue", `{"targetPosition":1}`, "http://castdock.test")
	if top.Code != http.StatusNoContent {
		t.Fatalf("top placement status=%d body=%s", top.Code, top.Body.String())
	}
	assertServerQueue(t, store, []string{"two", "one"})

	invalid := performRequest(server, http.MethodPost, "http://castdock.test/api/episodes/"+strconv.FormatInt(byGUID["three"].ID, 10)+"/queue", `{"targetPosition":4}`, "http://castdock.test")
	if invalid.Code != http.StatusBadRequest || !strings.Contains(invalid.Body.String(), `"code":"invalid_queue_placement"`) {
		t.Fatalf("invalid placement status=%d body=%s", invalid.Code, invalid.Body.String())
	}
	assertServerQueue(t, store, []string{"two", "one"})
	unchanged, err := store.Episode(ctx, byGUID["three"].ID)
	if err != nil || unchanged.State != podcast.EpisodeStateInbox || unchanged.QueuePosition != nil {
		t.Fatalf("failed placement changed episode = %+v, %v", unchanged, err)
	}
}

func assertServerQueue(t *testing.T, store *storage.Store, want []string) {
	t.Helper()
	queued, err := store.QueuedEpisodes(context.Background())
	if err != nil || len(queued) != len(want) {
		t.Fatalf("QueuedEpisodes() = %+v, %v; want %v", queued, err, want)
	}
	for index, episode := range queued {
		if episode.GUID != want[index] || episode.QueuePosition == nil || *episode.QueuePosition != index+1 {
			t.Fatalf("queue[%d] = %+v, want %q at %d", index, episode, want[index], index+1)
		}
	}
}

func performRequest(server *Server, method, target, body, origin string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, target, strings.NewReader(body))
	if body != "" {
		request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	}
	if origin != "" {
		request.Header.Set("Origin", origin)
	}
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	return response
}
