package server

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	authn "github.com/rlommers/castdock/internal/auth"
	"github.com/rlommers/castdock/internal/discovery"
	"github.com/rlommers/castdock/internal/podcast"
)

type stubDirectory struct {
	capabilities discovery.Capabilities
	podcasts     []discovery.Podcast
	err          error
	lastSearch   discovery.SearchQuery
	lastTrending discovery.TrendingQuery
}

func (d *stubDirectory) Name() string                         { return "Stub Directory" }
func (d *stubDirectory) Capabilities() discovery.Capabilities { return d.capabilities }
func (d *stubDirectory) Search(_ context.Context, query discovery.SearchQuery) ([]discovery.Podcast, error) {
	d.lastSearch = query
	return d.podcasts, d.err
}
func (d *stubDirectory) Trending(_ context.Context, query discovery.TrendingQuery) ([]discovery.Podcast, error) {
	d.lastTrending = query
	return d.podcasts, d.err
}
func (d *stubDirectory) Categories(context.Context) ([]discovery.Category, error) {
	return []discovery.Category{{ID: "1", Name: "Arts"}}, d.err
}

func newDiscoveryTestServer(t *testing.T, repository Repository, directory discovery.Provider, authentication *authn.Manager) *Server {
	t.Helper()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	var service *discovery.Service
	if directory != nil {
		service = discovery.NewService(directory, repository, discovery.Options{Logger: logger})
	}
	server, err := New(repository, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10, Discovery: service, Authentication: authentication})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	return server
}

func getDiscover(t *testing.T, server *Server, target string) *httptest.ResponseRecorder {
	t.Helper()
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test"+target, nil))
	return response
}

func TestAPIDiscoverDisabled(t *testing.T) {
	server := newDiscoveryTestServer(t, &fakeRepository{}, nil, nil)
	response := getDiscover(t, server, "/api/discover")
	if response.Code != http.StatusOK || strings.TrimSpace(response.Body.String()) != `{"enabled":false,"capabilities":{"search":false,"trending":false,"categories":false,"countryFilter":false,"languageFilter":false}}` {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	for _, target := range []string{"/api/discover/search?q=go", "/api/discover/trending", "/api/discover/categories"} {
		assertAPIError(t, getDiscover(t, server, target), http.StatusServiceUnavailable, "discovery_disabled")
	}
}

func TestAPIDiscoverSearchReturnsMarkedSuggestions(t *testing.T) {
	updated := time.Date(2026, 12, 1, 8, 0, 0, 0, time.UTC)
	directory := &stubDirectory{
		capabilities: discovery.Capabilities{Search: true, Trending: true, CountryFilter: true},
		podcasts: []discovery.Podcast{
			{Title: "Subscribed Show", Author: "Me", FeedURL: "https://example.com/feed", Description: "<b>Bold</b> text", EpisodeCount: 12, LastUpdated: updated},
			{Title: "New Show", FeedURL: "https://new.example/feed"},
		},
	}
	repository := &fakeRepository{feeds: []podcast.Feed{{ID: 1, URL: "http://example.com/feed"}}}
	server := newDiscoveryTestServer(t, repository, directory, nil)

	info := getDiscover(t, server, "/api/discover")
	if !strings.Contains(info.Body.String(), `"provider":"Stub Directory"`) || !strings.Contains(info.Body.String(), `"countryFilter":true`) {
		t.Fatalf("info = %s", info.Body.String())
	}

	response := getDiscover(t, server, "/api/discover/search?q=show&country=NL&lang=nl&limit=5")
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d body = %s", response.Code, response.Body.String())
	}
	if directory.lastSearch.Country != "nl" || directory.lastSearch.Language != "" || directory.lastSearch.Limit != 5 {
		t.Fatalf("search query = %+v", directory.lastSearch)
	}
	var body struct {
		Items []map[string]any `json:"items"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(body.Items) != 2 {
		t.Fatalf("items = %v", body.Items)
	}
	first, second := body.Items[0], body.Items[1]
	if first["subscribed"] != true || first["description"] != "Bold text" || first["episodeCount"] != float64(12) || first["lastUpdated"] != "2026-12-01T08:00:00Z" {
		t.Fatalf("first = %v", first)
	}
	if second["subscribed"] != false || second["episodeCount"] != nil || second["artworkUrl"] != nil {
		t.Fatalf("second = %v", second)
	}
	if categories, ok := second["categories"].([]any); !ok || len(categories) != 0 {
		t.Fatalf("categories should be an empty array: %v", second["categories"])
	}
}

func TestAPIDiscoverValidationAndErrors(t *testing.T) {
	directory := &stubDirectory{capabilities: discovery.Capabilities{Search: true, Trending: true}}
	server := newDiscoveryTestServer(t, &fakeRepository{}, directory, nil)

	for _, target := range []string{
		"/api/discover/search?q=a",
		"/api/discover/search",
		"/api/discover/search?q=go&limit=0",
		"/api/discover/search?q=go&limit=abc",
		"/api/discover/search?q=go&country=usa",
		"/api/discover/trending?limit=51",
		"/api/discover/trending?category=a%20b",
	} {
		assertAPIError(t, getDiscover(t, server, target), http.StatusBadRequest, "invalid_query")
	}
	short := getDiscover(t, server, "/api/discover/search?q=a")
	if !strings.Contains(short.Body.String(), "Search must contain 2 to 100 characters.") {
		t.Fatalf("message = %s", short.Body.String())
	}

	assertAPIError(t, getDiscover(t, server, "/api/discover/categories"), http.StatusNotFound, "not_supported")

	directory.err = discovery.ErrUnavailable
	assertAPIError(t, getDiscover(t, server, "/api/discover/search?q=busy"), http.StatusServiceUnavailable, "directory_unavailable")
	directory.err = discovery.ErrUpstream
	assertAPIError(t, getDiscover(t, server, "/api/discover/trending?limit=7"), http.StatusBadGateway, "directory_error")
}

func TestAPIDiscoverRequiresAuthentication(t *testing.T) {
	directory := &stubDirectory{capabilities: discovery.Capabilities{Search: true}}
	authentication := authn.New("listener", "correct horse battery staple", time.Hour)
	server := newDiscoveryTestServer(t, &fakeRepository{}, directory, authentication)
	for _, target := range []string{"/api/discover", "/api/discover/search?q=go", "/api/discover/trending", "/api/discover/categories"} {
		assertAPIError(t, getDiscover(t, server, target), http.StatusUnauthorized, "authentication_required")
	}
	if directory.lastSearch.Term != "" {
		t.Fatal("directory called without a session")
	}
}

func TestAPIDiscoverNetworkEventsOmitSearchTerms(t *testing.T) {
	directory := &stubDirectory{capabilities: discovery.Capabilities{Search: true, Trending: true}}
	server := newDiscoveryTestServer(t, &fakeRepository{}, directory, nil)
	getDiscover(t, server, "/api/discover/search?q=private-term")
	getDiscover(t, server, "/api/discover/trending")
	events := server.networkEvents.recent()
	if len(events) != 2 {
		t.Fatalf("events = %+v", events)
	}
	descriptions := events[0].Description + "|" + events[1].Description
	if !strings.Contains(descriptions, "Podcast directory searched") || !strings.Contains(descriptions, "Podcast directory browsed") {
		t.Fatalf("descriptions = %q", descriptions)
	}
	for _, event := range events {
		if strings.Contains(event.Path, "private-term") {
			t.Fatalf("event path leaks query: %+v", event)
		}
	}
}
