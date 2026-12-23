package discovery

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
)

type fakeProvider struct {
	mu           sync.Mutex
	capabilities Capabilities
	podcasts     []Podcast
	categories   []Category
	err          error
	searches     []SearchQuery
	trending     []TrendingQuery
	calls        int
}

func (f *fakeProvider) Name() string               { return "Fake" }
func (f *fakeProvider) Capabilities() Capabilities { return f.capabilities }
func (f *fakeProvider) requestsPerMinute() int     { return 3 }

func (f *fakeProvider) Search(_ context.Context, query SearchQuery) ([]Podcast, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	f.searches = append(f.searches, query)
	return append([]Podcast(nil), f.podcasts...), f.err
}

func (f *fakeProvider) Trending(_ context.Context, query TrendingQuery) ([]Podcast, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	f.trending = append(f.trending, query)
	return append([]Podcast(nil), f.podcasts...), f.err
}

func (f *fakeProvider) Categories(context.Context) ([]Category, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls++
	return f.categories, f.err
}

type fakeLibrary []podcast.Feed

func (f fakeLibrary) ListFeeds(context.Context) ([]podcast.Feed, error) { return f, nil }

type clock struct{ now time.Time }

func (c *clock) Now() time.Time { return c.now }

func allCapabilities() Capabilities {
	return Capabilities{Search: true, Trending: true, Categories: true, CountryFilter: true, LanguageFilter: true}
}

func TestServiceDisabled(t *testing.T) {
	service := NewService(nil, nil, Options{})
	if service.Info().Enabled {
		t.Fatal("disabled service reports enabled")
	}
	if _, err := service.Search(context.Background(), SearchQuery{Term: "go"}); !errors.Is(err, ErrDisabled) {
		t.Fatalf("Search() error = %v", err)
	}
	if _, err := service.Trending(context.Background(), TrendingQuery{}); !errors.Is(err, ErrDisabled) {
		t.Fatalf("Trending() error = %v", err)
	}
	if _, err := service.Categories(context.Background()); !errors.Is(err, ErrDisabled) {
		t.Fatalf("Categories() error = %v", err)
	}
}

func TestServiceValidatesQueries(t *testing.T) {
	service := NewService(&fakeProvider{capabilities: allCapabilities()}, nil, Options{})
	for name, query := range map[string]SearchQuery{
		"too short":     {Term: " a "},
		"too long":      {Term: strings.Repeat("x", MaxTermRunes+1)},
		"limit":         {Term: "go", Limit: MaxLimit + 1},
		"negative":      {Term: "go", Limit: -1},
		"country":       {Term: "go", Country: "usa"},
		"language":      {Term: "go", Language: "e1"},
		"country ascii": {Term: "go", Country: "ñl"},
	} {
		if _, err := service.Search(context.Background(), query); !errors.Is(err, ErrInvalidQuery) {
			t.Errorf("%s: error = %v, want ErrInvalidQuery", name, err)
		}
	}
	if _, err := service.Trending(context.Background(), TrendingQuery{Category: "news & politics"}); !errors.Is(err, ErrInvalidQuery) {
		t.Errorf("category: error = %v", err)
	}
}

func TestServiceDropsFiltersTheDirectoryCannotHonor(t *testing.T) {
	provider := &fakeProvider{capabilities: Capabilities{Search: true, Trending: true, CountryFilter: true}}
	service := NewService(provider, nil, Options{})
	if _, err := service.Search(context.Background(), SearchQuery{Term: "  go   time ", Country: "NL", Language: "nl"}); err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if got := provider.searches[0]; got.Term != "go time" || got.Country != "nl" || got.Language != "" || got.Limit != DefaultLimit {
		t.Fatalf("search query = %+v", got)
	}
	if _, err := service.Trending(context.Background(), TrendingQuery{Category: "55", Language: "en"}); err != nil {
		t.Fatalf("Trending() error = %v", err)
	}
	if got := provider.trending[0]; got.Category != "" || got.Language != "" {
		t.Fatalf("trending query = %+v", got)
	}
	if _, err := service.Categories(context.Background()); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("Categories() error = %v", err)
	}
}

func TestServiceNormalizesResults(t *testing.T) {
	provider := &fakeProvider{capabilities: allCapabilities(), podcasts: []Podcast{
		{Title: "  Good\nShow ", FeedURL: "https://example.com/feed#frag", ArtworkURL: "javascript:alert(1)", Description: "<p>Hello <script>alert(1)</script><b>world</b></p>" + strings.Repeat("x", 600)},
		{Title: "Duplicate", FeedURL: "http://EXAMPLE.com/feed/"},
		{Title: "Bad URL", FeedURL: "ftp://example.com/feed"},
		{Title: "Credentials", FeedURL: "https://user:pw@example.org/feed"},
		{Title: "Other", FeedURL: "https://other.example/feed", ArtworkURL: "https://cdn.example/a.png", EpisodeCount: -4},
	}}
	results, err := NewService(provider, nil, Options{}).Search(context.Background(), SearchQuery{Term: "show"})
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if len(results) != 2 {
		t.Fatalf("results = %+v", results)
	}
	good := results[0]
	if good.Title != "Good Show" || good.FeedURL != "https://example.com/feed" || good.ArtworkURL != "" {
		t.Fatalf("good = %+v", good)
	}
	if strings.Contains(good.Description, "<") || strings.Contains(good.Description, "alert") || !strings.HasPrefix(good.Description, "Hello world") {
		t.Fatalf("description not plain text: %q", good.Description)
	}
	if runes := []rune(good.Description); len(runes) != maxDescriptionLen || runes[len(runes)-1] != '…' {
		t.Fatalf("description length = %d", len(runes))
	}
	if results[1].Title != "Other" || results[1].EpisodeCount != 0 || results[1].ArtworkURL != "https://cdn.example/a.png" {
		t.Fatalf("other = %+v", results[1])
	}
}

func TestServiceMarksSubscribedFeeds(t *testing.T) {
	provider := &fakeProvider{capabilities: allCapabilities(), podcasts: []Podcast{
		{Title: "Mine", FeedURL: "https://Example.com/feed"},
		{Title: "New", FeedURL: "https://new.example/feed"},
	}}
	library := fakeLibrary{{URL: "http://example.com/feed/"}}
	results, err := NewService(provider, library, Options{}).Search(context.Background(), SearchQuery{Term: "mine"})
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if !results[0].Subscribed || results[1].Subscribed {
		t.Fatalf("results = %+v", results)
	}
}

type fakeSavedList struct {
	items []podcast.SavedPodcast
	err   error
}

func (f *fakeSavedList) ListSavedPodcasts(context.Context) ([]podcast.SavedPodcast, error) {
	return f.items, f.err
}

func TestServiceMarksSavedPodcasts(t *testing.T) {
	provider := &fakeProvider{capabilities: allCapabilities(), podcasts: []Podcast{
		{Title: "Later", FeedURL: "https://Later.example/feed"},
		{Title: "Mine", FeedURL: "https://mine.example/feed"},
		{Title: "New", FeedURL: "https://new.example/feed"},
	}}
	library := fakeLibrary{{URL: "https://mine.example/feed"}}
	// A stale saved entry for a subscribed show never marks it: subscribed wins.
	saved := &fakeSavedList{items: []podcast.SavedPodcast{{ID: 4, FeedURL: "http://later.example/feed/"}, {ID: 9, FeedURL: "https://mine.example/feed"}}}
	service := NewService(provider, library, Options{Saved: saved})

	results, err := service.Search(context.Background(), SearchQuery{Term: "later"})
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if results[0].SavedID != 4 || results[0].Subscribed || results[1].SavedID != 0 || !results[1].Subscribed || results[2].SavedID != 0 {
		t.Fatalf("results = %+v", results)
	}

	// The list is read on every answer, so a cached directory result follows a removal.
	saved.items = nil
	results, err = service.Search(context.Background(), SearchQuery{Term: "later"})
	if err != nil || results[0].SavedID != 0 || provider.calls != 1 {
		t.Fatalf("after removal: results = %+v, error = %v, directory calls = %d", results, err, provider.calls)
	}

	saved.err = errors.New("database is closed")
	if _, err := service.Search(context.Background(), SearchQuery{Term: "later"}); err == nil {
		t.Fatal("a failing saved list should fail the request, as a failing library does")
	}
}

func TestServiceCachesSuccessesOnly(t *testing.T) {
	now := &clock{now: time.Unix(1765000000, 0)}
	provider := &fakeProvider{capabilities: allCapabilities(), err: errors.New("boom")}
	service := NewService(provider, nil, Options{Now: now.Now})
	query := SearchQuery{Term: "Go"}

	if _, err := service.Search(context.Background(), query); err == nil {
		t.Fatal("expected error")
	}
	provider.err = nil
	provider.podcasts = []Podcast{{Title: "Go", FeedURL: "https://go.example/feed"}}
	if _, err := service.Search(context.Background(), query); err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if _, err := service.Search(context.Background(), SearchQuery{Term: "go"}); err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if provider.calls != 2 {
		t.Fatalf("calls = %d, want error retried and case-insensitive cache hit", provider.calls)
	}
	now.now = now.now.Add(searchTTL + time.Second)
	if _, err := service.Search(context.Background(), query); err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if provider.calls != 3 {
		t.Fatalf("calls = %d, want refetch after expiry", provider.calls)
	}
}

func TestServiceRateLimitsUncachedRequests(t *testing.T) {
	now := &clock{now: time.Unix(1765000000, 0)}
	provider := &fakeProvider{capabilities: allCapabilities()}
	service := NewService(provider, nil, Options{Now: now.Now}) // fake budget: 3 a minute
	for _, term := range []string{"one", "two", "three"} {
		if _, err := service.Search(context.Background(), SearchQuery{Term: term}); err != nil {
			t.Fatalf("Search(%s) error = %v", term, err)
		}
	}
	if _, err := service.Search(context.Background(), SearchQuery{Term: "four"}); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("Search(four) error = %v, want ErrUnavailable", err)
	}
	if _, err := service.Search(context.Background(), SearchQuery{Term: "one"}); err != nil {
		t.Fatalf("cached search should not use budget: %v", err)
	}
	now.now = now.now.Add(20 * time.Second)
	if _, err := service.Search(context.Background(), SearchQuery{Term: "four"}); err != nil {
		t.Fatalf("Search(four) after refill error = %v", err)
	}
}

func TestServiceCachesCategories(t *testing.T) {
	provider := &fakeProvider{capabilities: allCapabilities(), categories: []Category{{ID: "1", Name: "Arts"}}}
	service := NewService(provider, nil, Options{})
	for range 3 {
		categories, err := service.Categories(context.Background())
		if err != nil || len(categories) != 1 {
			t.Fatalf("Categories() = %v, %v", categories, err)
		}
	}
	if provider.calls != 1 {
		t.Fatalf("calls = %d", provider.calls)
	}
}

func TestResultCacheEvictsLeastRecentlyUsed(t *testing.T) {
	cache := newResultCache(2, time.Now)
	cache.put("a", 1, time.Hour)
	cache.put("b", 2, time.Hour)
	cache.get("a")
	cache.put("c", 3, time.Hour)
	if _, ok := cache.get("b"); ok {
		t.Fatal("b should be evicted")
	}
	if _, ok := cache.get("a"); !ok {
		t.Fatal("a should remain")
	}
}

func TestGetJSONMapsFailuresWithoutLeakingQueries(t *testing.T) {
	cases := map[string]struct {
		handler http.HandlerFunc
		want    error
	}{
		"rate limited": {func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTooManyRequests) }, ErrUnavailable},
		"server error": {func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusInternalServerError) }, ErrUpstream},
		"bad json":     {func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("<html>")) }, ErrUpstream},
		"too large": {func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"x":"`))
			_, _ = w.Write(bytes.Repeat([]byte("a"), maxResponseBytes))
			_, _ = w.Write([]byte(`"}`))
		}, ErrUpstream},
		"foreign redirect": {func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, "http://elsewhere.invalid/x", http.StatusFound)
		}, ErrUpstream},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(tc.handler)
			defer server.Close()
			request, _ := http.NewRequest(http.MethodGet, server.URL+"/search?term=secret-term", nil)
			var target map[string]any
			err := getJSON(context.Background(), newHTTPClient(), request, &target)
			if !errors.Is(err, tc.want) {
				t.Fatalf("error = %v, want %v", err, tc.want)
			}
			if strings.Contains(err.Error(), "secret-term") {
				t.Fatalf("error leaks query: %v", err)
			}
		})
	}
}

func TestServiceLogsFailuresWithoutQueries(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	provider := &fakeProvider{capabilities: allCapabilities(), err: ErrUpstream}
	if _, err := NewService(provider, nil, Options{Logger: logger}).Search(context.Background(), SearchQuery{Term: "private-term"}); err == nil {
		t.Fatal("expected error")
	}
	if !strings.Contains(logs.String(), "provider=Fake") || strings.Contains(logs.String(), "private-term") {
		t.Fatalf("logs = %s", logs.String())
	}
}

func TestServiceFallsBackToStaleResultsWhenTheDirectoryFails(t *testing.T) {
	now := &clock{now: time.Unix(1765000000, 0)}
	provider := &fakeProvider{capabilities: allCapabilities(), podcasts: []Podcast{{Title: "Cached", FeedURL: "https://cached.example/feed"}}}
	service := NewService(provider, nil, Options{Now: now.Now})
	if _, err := service.Trending(context.Background(), TrendingQuery{}); err != nil {
		t.Fatalf("Trending() error = %v", err)
	}
	now.now = now.now.Add(trendingTTL + time.Minute)
	provider.err = ErrUnavailable
	results, err := service.Trending(context.Background(), TrendingQuery{})
	if err != nil || len(results) != 1 || results[0].Title != "Cached" {
		t.Fatalf("Trending() = %+v, %v; want stale results", results, err)
	}
	if provider.calls != 2 {
		t.Fatalf("calls = %d, want a fresh attempt before falling back", provider.calls)
	}
	if _, err := service.Trending(context.Background(), TrendingQuery{Category: "7"}); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("uncached query error = %v, want ErrUnavailable", err)
	}
}

func TestGetJSONCancellationDoesNotExposeTheQuery(t *testing.T) {
	started := make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		close(started)
		<-r.Context().Done()
	}))
	defer server.Close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		<-started
		cancel()
	}()
	request, _ := http.NewRequest(http.MethodGet, server.URL+"/search?term=secret-term", nil)
	var target map[string]any
	err := getJSON(ctx, newHTTPClient(), request, &target)
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("error = %v, want context.Canceled", err)
	}
	if strings.Contains(err.Error(), "secret-term") {
		t.Fatalf("error leaks query: %v", err)
	}
}

func TestDirectoryClientFollowsAtMostMaxRedirects(t *testing.T) {
	for redirects, wantErr := range map[int]bool{maxRedirects: false, maxRedirects + 1: true} {
		requests := 0
		server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			requests++
			if requests <= redirects {
				http.Redirect(w, r, fmt.Sprintf("/hop/%d", requests), http.StatusFound)
				return
			}
			_, _ = w.Write([]byte(`{"ok":true}`))
		}))
		request, _ := http.NewRequest(http.MethodGet, server.URL+"/start", nil)
		var target map[string]any
		err := getJSON(context.Background(), newHTTPClient(), request, &target)
		server.Close()
		if (err != nil) != wantErr {
			t.Errorf("%d redirects: error = %v, want an error: %v", redirects, err, wantErr)
		}
		if wantErr && requests != maxRedirects+1 {
			t.Errorf("%d redirects: the directory saw %d requests, want the original and %d redirects", redirects, requests, maxRedirects)
		}
	}
}

// When the request budget is spent, an expired list of categories is served
// rather than an error, as for search and trending.
func TestServiceServesStaleCategoriesWhenTheBudgetIsSpent(t *testing.T) {
	now := &clock{now: time.Unix(1765000000, 0)}
	provider := &fakeProvider{capabilities: allCapabilities(), categories: []Category{{ID: "1", Name: "Arts"}}}
	service := NewService(provider, nil, Options{Now: now.Now}) // fake budget: 3 a minute
	if _, err := service.Categories(context.Background()); err != nil {
		t.Fatalf("Categories() error = %v", err)
	}
	now.now = now.now.Add(categoriesTTL + time.Minute)
	for _, term := range []string{"one", "two", "three"} {
		if _, err := service.Search(context.Background(), SearchQuery{Term: term}); err != nil {
			t.Fatalf("Search(%s) error = %v", term, err)
		}
	}
	calls := provider.calls
	categories, err := service.Categories(context.Background())
	if err != nil || len(categories) != 1 || categories[0].Name != "Arts" {
		t.Fatalf("Categories() with the budget spent = %v, %v; want the stale list", categories, err)
	}
	if provider.calls != calls {
		t.Fatalf("the directory was asked %d more times with the budget spent", provider.calls-calls)
	}

	// Without an earlier answer there is nothing to fall back to.
	empty := NewService(&fakeProvider{capabilities: allCapabilities()}, nil, Options{Now: now.Now})
	for _, term := range []string{"one", "two", "three"} {
		if _, err := empty.Search(context.Background(), SearchQuery{Term: term}); err != nil {
			t.Fatalf("Search(%s) error = %v", term, err)
		}
	}
	if _, err := empty.Categories(context.Background()); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("Categories() without a cached answer error = %v, want ErrUnavailable", err)
	}
}
