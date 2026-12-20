package server

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/syndication"
)

func TestArchiveSearchRejectsAnOverlongTerm(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	for length, want := range map[int]int{apiMaxSearchRunes: http.StatusOK, apiMaxSearchRunes + 1: http.StatusBadRequest} {
		request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/archive?q="+strings.Repeat("a", length), nil)
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, request)
		if response.Code != want {
			t.Errorf("%d characters: status = %d, want %d (%s)", length, response.Code, want, response.Body.String())
		}
		if want == http.StatusBadRequest && !strings.Contains(response.Body.String(), "invalid_search") {
			t.Errorf("%d characters: body = %s, want invalid_search", length, response.Body.String())
		}
	}
}

func TestMarkEpisodePlayedPassesTheClientTimestamp(t *testing.T) {
	now := time.Now().UTC().Truncate(time.Microsecond)
	stamp := func(at time.Time) string { return `{"clientUpdatedAt":"` + at.Format(time.RFC3339Nano) + `"}` }
	cases := []struct {
		name   string
		body   string
		status int
		want   time.Time
	}{
		{name: "no body", body: "", status: http.StatusNoContent},
		{name: "empty object", body: "{}", status: http.StatusNoContent},
		{name: "client clock ahead", body: stamp(now.Add(4 * time.Minute)), status: http.StatusNoContent, want: now.Add(4 * time.Minute)},
		{name: "client clock behind", body: stamp(now.Add(-4 * time.Minute)), status: http.StatusNoContent, want: now.Add(-4 * time.Minute)},
		// A clock this far off is not trusted, but the action still happens.
		{name: "clock far ahead", body: stamp(now.Add(time.Hour)), status: http.StatusNoContent},
		{name: "clock far behind", body: stamp(now.Add(-time.Hour)), status: http.StatusNoContent},
		{name: "not an object", body: `"now"`, status: http.StatusBadRequest},
		{name: "unknown field", body: `{"position":1}`, status: http.StatusBadRequest},
		{name: "two objects", body: `{}{}`, status: http.StatusBadRequest},
	}
	for _, test := range cases {
		t.Run(test.name, func(t *testing.T) {
			repository := &fakeRepository{}
			server := newTestServer(t, repository)
			request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/episodes/42/played", strings.NewReader(test.body))
			request.Header.Set("X-CastDock-Client", "ios")
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, request)
			if response.Code != test.status {
				t.Fatalf("status = %d, want %d (%s)", response.Code, test.status, response.Body.String())
			}
			if test.status != http.StatusNoContent {
				if repository.playedID != 0 {
					t.Fatalf("episode %d was marked played despite the rejected body", repository.playedID)
				}
				return
			}
			if repository.playedID != 42 || !repository.playedAt.Equal(test.want) {
				t.Fatalf("played episode %d at %s, want 42 at %s", repository.playedID, repository.playedAt, test.want)
			}
		})
	}
}

// A subscribe or single-feed refresh fetches on behalf of its request, and
// http.Server.Shutdown waits for handlers without cancelling them, so the
// fetch has to end when graceful shutdown starts.
func TestRequestOwnedFeedFetchesEndWhenShutdownStarts(t *testing.T) {
	for _, test := range []struct{ name, method, path, body string }{
		{name: "subscribe", method: http.MethodPost, path: "/api/feeds", body: `{"url":"FEED"}`},
		{name: "refresh", method: http.MethodPost, path: "/api/feeds/1/refresh"},
	} {
		t.Run(test.name, func(t *testing.T) {
			fetchStarted := make(chan struct{}, 1)
			feedServer := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
				fetchStarted <- struct{}{}
				<-r.Context().Done()
			}))
			defer feedServer.Close()

			repository := &backgroundRefreshRepository{
				feed:  podcast.Feed{ID: 1, URL: feedServer.URL, Title: "Slow feed"},
				saved: make(chan struct{}),
			}
			logger := slog.New(slog.NewTextHandler(io.Discard, nil))
			service := syndication.NewService(context.Background(), repository, syndication.NewFetcher(30*time.Second, 1<<20, true), logger, 1)
			server := newTestServerWithService(t, &fakeRepository{}, service)

			request := httptest.NewRequest(test.method, "http://castdock.test"+test.path, strings.NewReader(strings.Replace(test.body, "FEED", feedServer.URL, 1)))
			request.Header.Set("Origin", "http://castdock.test")
			response := httptest.NewRecorder()
			finished := make(chan struct{})
			go func() {
				server.Handler().ServeHTTP(response, request)
				close(finished)
			}()

			select {
			case <-fetchStarted:
			case <-time.After(5 * time.Second):
				t.Fatal("the feed was never requested")
			}
			select {
			case <-finished:
				t.Fatal("the handler returned before the feed answered")
			case <-time.After(50 * time.Millisecond):
			}

			server.CloseStreams()
			select {
			case <-finished:
			case <-time.After(5 * time.Second):
				t.Fatal("the handler kept waiting for the feed after shutdown started")
			}
		})
	}
}
