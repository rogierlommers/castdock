package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	authn "github.com/rlommers/castdock/internal/auth"
	"github.com/rlommers/castdock/internal/discovery"
	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/storage"
)

func savedRequest(method, target, body string) *http.Request {
	request := httptest.NewRequest(method, "http://castdock.test"+target, strings.NewReader(body))
	request.Header.Set("Sec-Fetch-Site", "same-origin")
	return request
}

func serveSaved(server *Server, request *http.Request) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	return response
}

func TestAPISavedPodcastsList(t *testing.T) {
	savedAt := time.Date(2026, 12, 20, 18, 0, 0, 0, time.UTC)
	repository := &fakeRepository{savedPodcasts: []podcast.SavedPodcast{
		{ID: 3, FeedURL: "https://show.example/feed", Title: "The Show", Author: "Host", ArtworkURL: "https://show.example/art.jpg", Description: "About it.", SavedAt: savedAt},
		{ID: 2, FeedURL: "https://plain.example/rss", SavedAt: savedAt.Add(-time.Hour)},
	}}
	server := newDiscoveryTestServer(t, repository, nil, nil)

	response := getDiscover(t, server, "/api/saved-podcasts")

	want := `{"items":[{"id":3,"feedUrl":"https://show.example/feed","title":"The Show","author":"Host","artworkUrl":"https://show.example/art.jpg","description":"About it.","savedAt":"2026-12-20T18:00:00Z"},{"id":2,"feedUrl":"https://plain.example/rss","title":"","author":"","description":"","savedAt":"2026-12-20T17:00:00Z"}]}`
	if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != want {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}

	empty := getDiscover(t, newDiscoveryTestServer(t, &fakeRepository{}, nil, nil), "/api/saved-podcasts")
	if strings.TrimSpace(empty.Body.String()) != `{"items":[]}` {
		t.Fatalf("empty list = %s", empty.Body.String())
	}
}

func TestAPISavePodcastStoresCleanedSuggestion(t *testing.T) {
	repository := &fakeRepository{saveCreated: true}
	server := newDiscoveryTestServer(t, repository, nil, nil)

	response := serveSaved(server, savedRequest(http.MethodPost, "/api/saved-podcasts",
		`{"feedUrl":" HTTPS://Show.example/feed#top ","title":"  The\n Show ","author":"Host","artworkUrl":"javascript:alert(1)","description":"Line one.\n\n  Line two.\u0000"}`))

	if response.Code != http.StatusCreated {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	want := podcast.SavedPodcast{FeedURL: "https://Show.example/feed", Title: "The Show", Author: "Host", Description: "Line one.\nLine two."}
	if repository.savePodcast != want {
		t.Fatalf("saved = %+v, want %+v", repository.savePodcast, want)
	}
	if got := strings.TrimSpace(response.Body.String()); got != `{"id":7,"feedUrl":"https://Show.example/feed","title":"The Show","author":"Host","description":"Line one.\nLine two.","savedAt":"2026-12-23T09:30:00Z"}` {
		t.Fatalf("body = %s", got)
	}

	// Saving a show that is already on the list answers 200 with the stored entry.
	repository.saveCreated = false
	again := serveSaved(server, savedRequest(http.MethodPost, "/api/saved-podcasts", `{"feedUrl":"https://show.example/feed"}`))
	if again.Code != http.StatusOK {
		t.Fatalf("repeat status = %d body = %s", again.Code, again.Body.String())
	}
}

func TestAPISavePodcastCutsLongText(t *testing.T) {
	repository := &fakeRepository{saveCreated: true}
	server := newDiscoveryTestServer(t, repository, nil, nil)
	body, err := json.Marshal(map[string]string{
		"feedUrl": "https://show.example/feed", "title": strings.Repeat("t", 400), "description": strings.Repeat("é", 900),
	})
	if err != nil {
		t.Fatal(err)
	}

	response := serveSaved(server, savedRequest(http.MethodPost, "/api/saved-podcasts", string(body)))

	if response.Code != http.StatusCreated {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if got := len([]rune(repository.savePodcast.Title)); got != podcast.MaxSavedNameRunes {
		t.Fatalf("title runes = %d", got)
	}
	if got := len([]rune(repository.savePodcast.Description)); got != podcast.MaxSavedDescriptionRunes {
		t.Fatalf("description runes = %d", got)
	}
}

func TestAPISavePodcastRejectsInvalidRequests(t *testing.T) {
	repository := &fakeRepository{saveCreated: true}
	server := newDiscoveryTestServer(t, repository, nil, nil)

	for name, test := range map[string]struct{ body, code string }{
		"empty body":      {``, "invalid_request"},
		"no feed URL":     {`{"title":"The Show"}`, "invalid_request"},
		"unknown field":   {`{"feedUrl":"https://show.example/feed","subscribe":true}`, "invalid_request"},
		"two objects":     {`{"feedUrl":"https://show.example/feed"}{}`, "invalid_request"},
		"not HTTP":        {`{"feedUrl":"file:///etc/passwd"}`, "invalid_feed_url"},
		"credentials":     {`{"feedUrl":"https://user:secret@show.example/feed"}`, "invalid_feed_url"},
		"no host":         {`{"feedUrl":"https:///feed"}`, "invalid_feed_url"},
		"overlong URL":    {`{"feedUrl":"https://show.example/` + strings.Repeat("a", podcast.MaxSavedURLBytes) + `"}`, "invalid_feed_url"},
		"wrong text type": {`{"feedUrl":"https://show.example/feed","title":7}`, "invalid_request"},
	} {
		t.Run(name, func(t *testing.T) {
			assertAPIError(t, serveSaved(server, savedRequest(http.MethodPost, "/api/saved-podcasts", test.body)), http.StatusBadRequest, test.code)
		})
	}
	if repository.savePodcast != (podcast.SavedPodcast{}) {
		t.Fatalf("an invalid request reached the repository: %+v", repository.savePodcast)
	}

	repository.savePodcastErr = podcast.ErrAlreadySubscribed
	assertAPIError(t, serveSaved(server, savedRequest(http.MethodPost, "/api/saved-podcasts", `{"feedUrl":"https://show.example/feed"}`)), http.StatusConflict, "already_subscribed")
	repository.savePodcastErr = podcast.ErrSavedListFull
	assertAPIError(t, serveSaved(server, savedRequest(http.MethodPost, "/api/saved-podcasts", `{"feedUrl":"https://show.example/feed"}`)), http.StatusConflict, "saved_list_full")
}

func TestAPIRemoveSavedPodcast(t *testing.T) {
	repository := &fakeRepository{}
	server := newDiscoveryTestServer(t, repository, nil, nil)

	response := serveSaved(server, savedRequest(http.MethodDelete, "/api/saved-podcasts/12", ""))
	if response.Code != http.StatusNoContent || repository.removedSaved != 12 {
		t.Fatalf("status = %d removed = %d", response.Code, repository.removedSaved)
	}

	repository.removeSavedErr = storage.ErrNotFound
	assertAPIError(t, serveSaved(server, savedRequest(http.MethodDelete, "/api/saved-podcasts/13", "")), http.StatusNotFound, "saved_podcast_not_found")
	assertAPIError(t, serveSaved(server, savedRequest(http.MethodDelete, "/api/saved-podcasts/zero", "")), http.StatusNotFound, "saved_podcast_not_found")
}

func TestAPISavedPodcastWritesFollowTheOriginRules(t *testing.T) {
	repository := &fakeRepository{saveCreated: true}
	server := newDiscoveryTestServer(t, repository, nil, nil)
	body := `{"feedUrl":"https://show.example/feed"}`

	crossSite := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/saved-podcasts", strings.NewReader(body))
	crossSite.Header.Set("Sec-Fetch-Site", "cross-site")
	assertAPIError(t, serveSaved(server, crossSite), http.StatusForbidden, "cross_origin_rejected")

	bare := httptest.NewRequest(http.MethodDelete, "http://castdock.test/api/saved-podcasts/1", nil)
	assertAPIError(t, serveSaved(server, bare), http.StatusForbidden, "cross_origin_rejected")
	if repository.savePodcast.FeedURL != "" || repository.removedSaved != 0 {
		t.Fatal("a rejected write reached the repository")
	}

	for _, client := range []string{"ios", "macos"} {
		native := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/saved-podcasts", strings.NewReader(body))
		native.Header.Set("X-CastDock-Client", client)
		if response := serveSaved(server, native); response.Code != http.StatusCreated {
			t.Fatalf("%s save status = %d body = %s", client, response.Code, response.Body.String())
		}
		remove := httptest.NewRequest(http.MethodDelete, "http://castdock.test/api/saved-podcasts/1", nil)
		remove.Header.Set("X-CastDock-Client", client)
		if response := serveSaved(server, remove); response.Code != http.StatusNoContent {
			t.Fatalf("%s remove status = %d", client, response.Code)
		}
	}
}

func TestAPISavedPodcastsRequireAuthentication(t *testing.T) {
	repository := &fakeRepository{}
	authentication := authn.New("listener", "correct horse battery staple", time.Hour)
	server := newDiscoveryTestServer(t, repository, nil, authentication)

	assertAPIError(t, getDiscover(t, server, "/api/saved-podcasts"), http.StatusUnauthorized, "authentication_required")
	assertAPIError(t, serveSaved(server, savedRequest(http.MethodPost, "/api/saved-podcasts", `{"feedUrl":"https://show.example/feed"}`)), http.StatusUnauthorized, "authentication_required")
	assertAPIError(t, serveSaved(server, savedRequest(http.MethodDelete, "/api/saved-podcasts/1", "")), http.StatusUnauthorized, "authentication_required")
	if repository.savePodcast.FeedURL != "" || repository.removedSaved != 0 {
		t.Fatal("a write without a session reached the repository")
	}
}

// The feed URL of a saved podcast can carry a private token: it must not show
// up in logs, network events or traffic categories.
func TestAPISavedPodcastsKeepFeedURLsOutOfLogsAndEvents(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	repository := &fakeRepository{saveCreated: true}
	server, err := New(repository, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10, AccessLog: true})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}

	serveSaved(server, savedRequest(http.MethodPost, "/api/saved-podcasts", `{"feedUrl":"https://private.example/feed?token=s3cret","title":"Private Show"}`))
	serveSaved(server, savedRequest(http.MethodDelete, "/api/saved-podcasts/7", ""))
	getDiscover(t, server, "/api/saved-podcasts")

	if strings.Contains(logs.String(), "private.example") || strings.Contains(logs.String(), "s3cret") {
		t.Fatalf("logs name the feed: %s", logs.String())
	}
	events := server.networkEvents.recent()
	if len(events) != 3 {
		t.Fatalf("events = %+v", events)
	}
	descriptions := []string{events[2].Description, events[1].Description, events[0].Description}
	if strings.Join(descriptions, "|") != "Podcast saved for later|Saved podcast removed|Saved podcasts synchronized" {
		t.Fatalf("descriptions = %q", descriptions)
	}
	for _, event := range events {
		if strings.Contains(event.Path, "example") || strings.Contains(event.Path, "token") {
			t.Fatalf("event path names the feed: %+v", event)
		}
	}
}

// With a real store: a saved show is marked in directory results, and
// subscribing takes it off the list again.
func TestSavedPodcastLifecycleAgainstStore(t *testing.T) {
	ctx := context.Background()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	store, err := storage.Open(ctx, filepath.Join(t.TempDir(), "castdock.db"), logger)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}
	t.Cleanup(func() { store.Close() })
	directory := &stubDirectory{
		capabilities: discovery.Capabilities{Search: true},
		podcasts: []discovery.Podcast{
			{Title: "Later Show", Author: "Host", FeedURL: "https://later.example/feed/", ArtworkURL: "https://later.example/art.jpg", Description: "Maybe one day."},
			{Title: "Other Show", FeedURL: "https://other.example/feed"},
		},
	}
	service := discovery.NewService(directory, store, discovery.Options{Logger: logger, Saved: store})
	server, err := New(store, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10, Discovery: service})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	search := func() []map[string]any {
		t.Helper()
		var body struct {
			Items []map[string]any `json:"items"`
		}
		response := getDiscover(t, server, "/api/discover/search?q=show")
		if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil || len(body.Items) != 2 {
			t.Fatalf("search = %s (%v)", response.Body.String(), err)
		}
		return body.Items
	}

	if items := search(); items[0]["savedId"] != nil || items[1]["savedId"] != nil {
		t.Fatalf("nothing is saved yet: %v", items)
	}

	// The scheme differs from the directory's URL: it is still the same show.
	created := serveSaved(server, savedRequest(http.MethodPost, "/api/saved-podcasts",
		`{"feedUrl":"http://later.example/feed","title":"Later Show","author":"Host","artworkUrl":"https://later.example/art.jpg","description":"Maybe one day."}`))
	if created.Code != http.StatusCreated {
		t.Fatalf("save status = %d body = %s", created.Code, created.Body.String())
	}
	var saved apiSavedPodcast
	if err := json.Unmarshal(created.Body.Bytes(), &saved); err != nil || saved.ID == 0 || saved.SavedAt.IsZero() {
		t.Fatalf("saved = %+v (%v)", saved, err)
	}
	if feeds, err := store.ListFeeds(ctx); err != nil || len(feeds) != 0 {
		t.Fatalf("saving must not subscribe: feeds = %v, %v", feeds, err)
	}
	if items := search(); items[0]["savedId"] != float64(saved.ID) || items[0]["subscribed"] != false || items[1]["savedId"] != nil {
		t.Fatalf("marked results = %v", items)
	}

	if _, added, err := store.AddFeed(ctx, "https://later.example/feed/"); err != nil || !added {
		t.Fatalf("AddFeed() added = %v, error = %v", added, err)
	}
	list := getDiscover(t, server, "/api/saved-podcasts")
	if strings.TrimSpace(list.Body.String()) != `{"items":[]}` {
		t.Fatalf("list after subscribing = %s", list.Body.String())
	}
	if items := search(); items[0]["subscribed"] != true || items[0]["savedId"] != nil {
		t.Fatalf("results after subscribing = %v", items)
	}
	assertAPIError(t, serveSaved(server, savedRequest(http.MethodPost, "/api/saved-podcasts", `{"feedUrl":"https://later.example/feed"}`)), http.StatusConflict, "already_subscribed")
	assertAPIError(t, serveSaved(server, savedRequest(http.MethodDelete, "/api/saved-podcasts/"+jsonNumber(saved.ID), "")), http.StatusNotFound, "saved_podcast_not_found")
}

func jsonNumber(value int64) string {
	encoded, _ := json.Marshal(value)
	return string(encoded)
}
