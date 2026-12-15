package discovery

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	contents, err := os.ReadFile(filepath.Join("testdata", name))
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	return contents
}

func newTestPodcastIndex(t *testing.T, handler http.HandlerFunc) *PodcastIndex {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	provider := NewPodcastIndex("test-key", "test-secret")
	provider.baseURL = server.URL
	provider.now = func() time.Time { return time.Unix(1765000000, 0) }
	return provider
}

func TestPodcastIndexSignsRequests(t *testing.T) {
	// printf '%s' "test-keytest-secret1765000000" | shasum -a 1
	const wantSignature = "da20f06d8c0f4b8de4f664ed54d8338dce0762b3"
	if got := podcastIndexSignature("test-key", "test-secret", "1765000000"); got != wantSignature {
		t.Fatalf("signature = %q", got)
	}
	var headers http.Header
	provider := newTestPodcastIndex(t, func(w http.ResponseWriter, r *http.Request) {
		headers = r.Header.Clone()
		_, _ = w.Write(fixture(t, "podcastindex_search.json"))
	})
	if _, err := provider.Search(context.Background(), SearchQuery{Term: "go", Limit: 10}); err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if headers.Get("X-Auth-Key") != "test-key" || headers.Get("X-Auth-Date") != "1765000000" {
		t.Fatalf("auth headers = %v", headers)
	}
	if headers.Get("Authorization") != wantSignature {
		t.Fatalf("Authorization = %q", headers.Get("Authorization"))
	}
	if !strings.HasPrefix(headers.Get("User-Agent"), "CastDock/") {
		t.Fatalf("User-Agent = %q", headers.Get("User-Agent"))
	}
	if strings.Contains(strings.Join(headers.Values("Authorization"), ""), "test-secret") {
		t.Fatal("secret sent in clear")
	}
}

func TestPodcastIndexSearchMapsAndFiltersFeeds(t *testing.T) {
	var query string
	provider := newTestPodcastIndex(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/search/byterm" {
			t.Errorf("path = %q", r.URL.Path)
		}
		query = r.URL.RawQuery
		_, _ = w.Write(fixture(t, "podcastindex_search.json"))
	})

	podcasts, err := provider.Search(context.Background(), SearchQuery{Term: "go time", Limit: 10})
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	if !strings.Contains(query, "q=go+time") || !strings.Contains(query, "max=10") {
		t.Fatalf("query = %q", query)
	}
	// The dead feed is dropped here; the empty URL is dropped later by normalization.
	if len(podcasts) != 3 {
		t.Fatalf("podcasts = %+v", podcasts)
	}
	first := podcasts[0]
	if first.Title != "Go Time" || first.ArtworkURL != "https://cdn.example/gotime.png" || first.EpisodeCount != 300 {
		t.Fatalf("first = %+v", first)
	}
	if strings.Join(first.Categories, ",") != "Technology,Tech" {
		t.Fatalf("categories = %v (want ordered by id)", first.Categories)
	}
	if first.LastUpdated != time.Unix(1765000000, 0).UTC() {
		t.Fatalf("lastUpdated = %v", first.LastUpdated)
	}
	if podcasts[1].Author != "Tweakers" {
		t.Fatalf("owner name fallback = %+v", podcasts[1])
	}

	podcasts, err = provider.Search(context.Background(), SearchQuery{Term: "go time", Language: "en", Limit: 10})
	if err != nil {
		t.Fatalf("Search(lang) error = %v", err)
	}
	if !strings.Contains(query, "max=40") {
		t.Fatalf("language search should over-fetch, query = %q", query)
	}
	for _, podcast := range podcasts {
		if podcast.Title == "Tweakers Podcast" {
			t.Fatalf("language filter kept a Dutch feed: %+v", podcasts)
		}
	}
	if len(podcasts) != 2 {
		t.Fatalf("language-filtered podcasts = %+v", podcasts)
	}
}

func TestPodcastIndexTrendingAndCategories(t *testing.T) {
	var trendingQuery string
	provider := newTestPodcastIndex(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/podcasts/trending":
			trendingQuery = r.URL.RawQuery
			_, _ = w.Write(fixture(t, "podcastindex_trending.json"))
		case "/categories/list":
			_, _ = w.Write(fixture(t, "podcastindex_categories.json"))
		default:
			http.NotFound(w, r)
		}
	})
	podcasts, err := provider.Trending(context.Background(), TrendingQuery{Category: "55", Language: "en", Limit: 5})
	if err != nil {
		t.Fatalf("Trending() error = %v", err)
	}
	for _, part := range []string{"cat=55", "lang=en", "max=5"} {
		if !strings.Contains(trendingQuery, part) {
			t.Fatalf("trending query %q missing %q", trendingQuery, part)
		}
	}
	if len(podcasts) != 1 || podcasts[0].LastUpdated != time.Unix(1765100000, 0).UTC() {
		t.Fatalf("trending = %+v", podcasts)
	}
	categories, err := provider.Categories(context.Background())
	if err != nil {
		t.Fatalf("Categories() error = %v", err)
	}
	if len(categories) != 2 || categories[0] != (Category{ID: "1", Name: "Arts"}) || categories[1] != (Category{ID: "2", Name: "Business"}) {
		t.Fatalf("categories = %+v", categories)
	}
}

func newTestApple(t *testing.T, handler http.HandlerFunc) *Apple {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	provider := NewApple()
	provider.searchBaseURL = server.URL
	provider.chartsBaseURL = server.URL
	return provider
}

func TestAppleSearchPassesCountryAndMapsResults(t *testing.T) {
	var query string
	provider := newTestApple(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/search" {
			t.Errorf("path = %q", r.URL.Path)
		}
		query = r.URL.RawQuery
		_, _ = w.Write(fixture(t, "apple_search.json"))
	})
	podcasts, err := provider.Search(context.Background(), SearchQuery{Term: "atp", Country: "nl", Limit: 20})
	if err != nil {
		t.Fatalf("Search() error = %v", err)
	}
	for _, part := range []string{"country=nl", "media=podcast", "entity=podcast", "term=atp", "limit=20"} {
		if !strings.Contains(query, part) {
			t.Fatalf("query %q missing %q", query, part)
		}
	}
	if len(podcasts) != 2 {
		t.Fatalf("podcasts = %+v", podcasts)
	}
	atp := podcasts[0]
	if atp.FeedURL != "https://atp.fm/rss" || atp.ArtworkURL != "https://is1.example/600.jpg" || atp.EpisodeCount != 650 {
		t.Fatalf("atp = %+v", atp)
	}
	if strings.Join(atp.Categories, ",") != "Technology" {
		t.Fatalf("categories = %v", atp.Categories)
	}
	if atp.LastUpdated.IsZero() {
		t.Fatal("release date not parsed")
	}
}

func TestAppleTrendingResolvesChartInOrder(t *testing.T) {
	var chartPath, lookupQuery string
	provider := newTestApple(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/podcasts.json"):
			chartPath = r.URL.Path
			_, _ = w.Write(fixture(t, "apple_chart.json"))
		case r.URL.Path == "/lookup":
			lookupQuery = r.URL.Query().Get("id")
			_, _ = w.Write(fixture(t, "apple_lookup.json"))
		default:
			http.NotFound(w, r)
		}
	})
	podcasts, err := provider.Trending(context.Background(), TrendingQuery{Limit: 10})
	if err != nil {
		t.Fatalf("Trending() error = %v", err)
	}
	if chartPath != "/api/v2/us/podcasts/top/50/podcasts.json" {
		t.Fatalf("chart path = %q (want default us store front)", chartPath)
	}
	if lookupQuery != "333,111" {
		t.Fatalf("lookup ids = %q", lookupQuery)
	}
	if len(podcasts) != 2 || podcasts[0].Title != "Chart Leader" || podcasts[1].Title != "Accidental Tech Podcast" {
		t.Fatalf("trending order = %+v", podcasts)
	}

	if _, err := provider.Trending(context.Background(), TrendingQuery{Country: "de", Limit: 1}); err != nil {
		t.Fatalf("Trending(de) error = %v", err)
	}
	if chartPath != "/api/v2/de/podcasts/top/50/podcasts.json" || lookupQuery != "333" {
		t.Fatalf("chart path = %q lookup = %q", chartPath, lookupQuery)
	}
	if _, err := provider.Categories(context.Background()); !errors.Is(err, ErrUnsupported) {
		t.Fatalf("Categories() error = %v, want ErrUnsupported", err)
	}
}

func TestAppleTrendingRetriesAStalledChart(t *testing.T) {
	var chartCalls int
	var mu sync.Mutex
	provider := newTestApple(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/podcasts.json"):
			mu.Lock()
			chartCalls++
			stall := chartCalls == 1
			mu.Unlock()
			if stall {
				select {
				case <-r.Context().Done():
				case <-time.After(2 * time.Second):
				}
				return
			}
			_, _ = w.Write(fixture(t, "apple_chart.json"))
		case r.URL.Path == "/lookup":
			_, _ = w.Write(fixture(t, "apple_lookup.json"))
		default:
			http.NotFound(w, r)
		}
	})
	provider.chartTimeout = 100 * time.Millisecond
	podcasts, err := provider.Trending(context.Background(), TrendingQuery{Limit: 10})
	if err != nil {
		t.Fatalf("Trending() error = %v", err)
	}
	if len(podcasts) != 2 || chartCalls != 2 {
		t.Fatalf("podcasts = %d, chart calls = %d", len(podcasts), chartCalls)
	}
}

func TestAppleTrendingGivesUpAfterRepeatedStalls(t *testing.T) {
	provider := newTestApple(t, func(w http.ResponseWriter, r *http.Request) {
		<-r.Context().Done()
	})
	provider.chartTimeout = 50 * time.Millisecond
	if _, err := provider.Trending(context.Background(), TrendingQuery{Limit: 10}); !errors.Is(err, ErrUnavailable) {
		t.Fatalf("Trending() error = %v, want ErrUnavailable", err)
	}
}
