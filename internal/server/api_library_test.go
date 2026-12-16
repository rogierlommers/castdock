package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	apidocs "github.com/rlommers/castdock/api"
	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/storage"
	"github.com/rlommers/castdock/internal/syndication"
	"gopkg.in/yaml.v3"
)

type libraryAPIRepository struct {
	*fakeRepository
	feedErr                   error
	feedEpisodes              []podcast.Episode
	feedEpisodeID             int64
	feedEpisodeLimit          int
	feedEpisodeOffset         int
	recentEpisodes            []podcast.Episode
	recentLimit, recentOffset int
	recentSearch              string
	stateEpisodes             []podcast.Episode
	state                     podcast.EpisodeState
	search                    string
	stateLimit, stateOffset   int
	searchEpisodes            []podcast.Episode
	titleSearch               string
	searchLimit, searchOffset int
	searchCalls               int
}

func (r *libraryAPIRepository) SearchEpisodes(_ context.Context, search string, limit, offset int) ([]podcast.Episode, error) {
	r.searchCalls++
	r.titleSearch, r.searchLimit, r.searchOffset = search, limit, offset
	return r.searchEpisodes, nil
}

func (r *libraryAPIRepository) Feed(context.Context, int64) (podcast.Feed, error) {
	return r.feed, r.feedErr
}

func (r *libraryAPIRepository) EpisodesForFeed(_ context.Context, id int64, limit, offset int) ([]podcast.Episode, error) {
	r.feedEpisodeID, r.feedEpisodeLimit, r.feedEpisodeOffset = id, limit, offset
	return r.feedEpisodes, nil
}

func (r *libraryAPIRepository) RecentEpisodes(_ context.Context, search string, limit, offset int) ([]podcast.Episode, error) {
	r.recentSearch, r.recentLimit, r.recentOffset = search, limit, offset
	return r.recentEpisodes, nil
}

func (r *libraryAPIRepository) EpisodesByState(_ context.Context, state podcast.EpisodeState, search string, limit, offset int) ([]podcast.Episode, error) {
	r.state, r.search, r.stateLimit, r.stateOffset = state, search, limit, offset
	return r.stateEpisodes, nil
}

type syndicationAPIRepository struct {
	mu       sync.Mutex
	feed     podcast.Feed
	feeds    []podcast.Feed
	created  bool
	addErr   error
	addCalls int
	results  []syndicationAddResult
	feedByID map[int64]podcast.Feed
}

type syndicationAddResult struct {
	feed    podcast.Feed
	created bool
	err     error
}

func (r *syndicationAPIRepository) AddFeed(_ context.Context, rawURL string) (podcast.Feed, bool, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.addCalls++
	if len(r.results) >= r.addCalls {
		result := r.results[r.addCalls-1]
		if result.feed.URL == "" {
			result.feed.URL = rawURL
		}
		r.feed = result.feed
		if r.feedByID == nil {
			r.feedByID = make(map[int64]podcast.Feed)
		}
		r.feedByID[result.feed.ID] = result.feed
		return result.feed, result.created, result.err
	}
	if r.feed.URL == "" {
		r.feed.URL = rawURL
	}
	return r.feed, r.created, r.addErr
}

func (r *syndicationAPIRepository) Feed(_ context.Context, id int64) (podcast.Feed, error) {
	if feed, ok := r.feedByID[id]; ok {
		return feed, nil
	}
	return r.feed, nil
}
func (r *syndicationAPIRepository) ListFeeds(context.Context) ([]podcast.Feed, error) {
	if r.feeds != nil {
		return r.feeds, nil
	}
	return []podcast.Feed{r.feed}, nil
}
func (r *syndicationAPIRepository) SaveParsedFeed(context.Context, int64, podcast.ParsedFeed, bool) error {
	return nil
}
func (r *syndicationAPIRepository) MarkFeedError(context.Context, int64, error) error { return nil }
func (r *syndicationAPIRepository) MarkFeedNotModified(context.Context, int64, string, string) error {
	return nil
}

func newLibraryAPIServer(t *testing.T, repository Repository, syndicationRepository *syndicationAPIRepository, options Options) *Server {
	t.Helper()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	var service *syndication.Service
	if syndicationRepository != nil {
		service = syndication.NewService(context.Background(), syndicationRepository, syndication.NewFetcher(time.Second, 1<<20, true), logger, 1)
	}
	if options.MaxOPMLBytes == 0 {
		options.MaxOPMLBytes = 1024
	}
	if options.MaxOPMLFeeds == 0 {
		options.MaxOPMLFeeds = 10
	}
	server, err := New(repository, service, logger, options)
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	return server
}

func TestAPIFeedsListAndDetail(t *testing.T) {
	checked := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	published := checked.Add(-time.Hour)
	repository := &libraryAPIRepository{fakeRepository: &fakeRepository{
		feeds: []podcast.Feed{{ID: 7, URL: "https://example.com/feed.xml", Title: "Podcast", EpisodeCount: 101, LastChecked: &checked, LastEpisodePublished: &published, PlaybackSpeed: 1.5, LastError: "last refresh failed"}},
		feed:  podcast.Feed{ID: 7, URL: "https://example.com/feed.xml", Title: "Podcast", Description: "About", SiteURL: "https://example.com", EpisodeCount: 101, LastChecked: &checked, LastEpisodePublished: &published, PlaybackSpeed: 1.5, LastError: "last refresh failed"},
	}}
	repository.feedEpisodes = []podcast.Episode{{ID: 9, FeedID: 7, FeedTitle: "Podcast", FeedImageURL: "https://example.com/feed.jpg", Title: "Episode", DescriptionHTML: `<p>safe</p><script>bad()</script>`, PublishedAt: &published, FeedPlaybackSpeed: 1.5}}
	server := newLibraryAPIServer(t, repository, nil, Options{})

	list := httptest.NewRecorder()
	server.Handler().ServeHTTP(list, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/feeds", nil))
	if list.Code != http.StatusOK || !strings.Contains(list.Body.String(), `"episodeCount":101`) || !strings.Contains(list.Body.String(), `"lastError":"last refresh failed"`) {
		t.Fatalf("feed list: status=%d body=%s", list.Code, list.Body.String())
	}

	detail := httptest.NewRecorder()
	server.Handler().ServeHTTP(detail, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/feeds/7?page=1", nil))
	if detail.Code != http.StatusOK {
		t.Fatalf("feed detail: status=%d body=%s", detail.Code, detail.Body.String())
	}
	var response struct {
		Feed struct {
			ID            int64   `json:"id"`
			PlaybackSpeed float64 `json:"playbackSpeed"`
			LastError     string  `json:"lastError"`
		} `json:"feed"`
		Items       []apiEpisodeResponse `json:"items"`
		Page        int                  `json:"page"`
		HasPrevious bool                 `json:"hasPrevious"`
		HasNext     bool                 `json:"hasNext"`
	}
	if err := json.Unmarshal(detail.Body.Bytes(), &response); err != nil {
		t.Fatalf("decode detail: %v", err)
	}
	if response.Feed.ID != 7 || response.Feed.PlaybackSpeed != 1.5 || response.Feed.LastError == "" || response.Page != 1 || response.HasPrevious || !response.HasNext {
		t.Fatalf("detail metadata = %#v", response)
	}
	if len(response.Items) != 1 || response.Items[0].ImageURL != "https://example.com/feed.jpg" || strings.Contains(response.Items[0].DescriptionHTML, "script") {
		t.Fatalf("detail items = %#v", response.Items)
	}
	if repository.feedEpisodeID != 7 || repository.feedEpisodeLimit != 100 || repository.feedEpisodeOffset != 0 {
		t.Fatalf("episode query = id %d limit %d offset %d", repository.feedEpisodeID, repository.feedEpisodeLimit, repository.feedEpisodeOffset)
	}
}

func TestAPIFeedDetailPaginationValidationAndNotFound(t *testing.T) {
	repository := &libraryAPIRepository{fakeRepository: &fakeRepository{feed: podcast.Feed{ID: 7, EpisodeCount: 250}}}
	server := newLibraryAPIServer(t, repository, nil, Options{})
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/feeds/7?page=2", nil))
	if response.Code != http.StatusOK || repository.feedEpisodeOffset != 100 || !strings.Contains(response.Body.String(), `"hasPrevious":true`) || !strings.Contains(response.Body.String(), `"hasNext":true`) {
		t.Fatalf("page 2: status=%d offset=%d body=%s", response.Code, repository.feedEpisodeOffset, response.Body.String())
	}

	for _, page := range []string{"0", "not-a-page", "999999999999999999"} {
		invalid := httptest.NewRecorder()
		server.Handler().ServeHTTP(invalid, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/feeds/7?page="+page, nil))
		assertAPIError(t, invalid, http.StatusBadRequest, "invalid_page")
	}

	repository.feedErr = storage.ErrNotFound
	notFound := httptest.NewRecorder()
	server.Handler().ServeHTTP(notFound, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/feeds/7", nil))
	assertAPIError(t, notFound, http.StatusNotFound, "feed_not_found")
}

func TestAPISubscribeOutcomes(t *testing.T) {
	validFeed := `<?xml version="1.0"?><rss version="2.0"><channel><title>Subscribed</title><link>https://example.com</link><description>Example</description></channel></rss>`
	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, validFeed) }))
	defer feedServer.Close()
	failingServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "publisher detail", http.StatusInternalServerError)
	}))
	defer failingServer.Close()

	tests := []struct {
		name       string
		repository *syndicationAPIRepository
		wantStatus int
		outcome    string
	}{
		{name: "created", repository: &syndicationAPIRepository{feed: podcast.Feed{ID: 1, URL: feedServer.URL, Title: "Subscribed"}, created: true}, wantStatus: http.StatusCreated, outcome: "created"},
		{name: "existing", repository: &syndicationAPIRepository{feed: podcast.Feed{ID: 2, URL: feedServer.URL, Title: "Existing"}, created: false}, wantStatus: http.StatusOK, outcome: "existing"},
		{name: "created with first refresh error", repository: &syndicationAPIRepository{feed: podcast.Feed{ID: 3, URL: failingServer.URL, Title: "Pending"}, created: true}, wantStatus: http.StatusCreated, outcome: "created_with_refresh_error"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			server := newLibraryAPIServer(t, &fakeRepository{}, test.repository, Options{})
			request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/feeds", strings.NewReader(`{"url":"`+test.repository.feed.URL+`"}`))
			request.Header.Set("Origin", "http://castdock.test")
			request.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, request)
			if response.Code != test.wantStatus || !strings.Contains(response.Body.String(), `"outcome":"`+test.outcome+`"`) || !strings.Contains(response.Body.String(), `"feed"`) {
				t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
			}
			if test.outcome == "created_with_refresh_error" && (strings.Contains(response.Body.String(), "publisher detail") || !strings.Contains(response.Body.String(), `"refreshError"`)) {
				t.Fatalf("refresh failure was not safe structured data: %s", response.Body.String())
			}
		})
	}
}

func TestAPISubscribeRejectsInvalidPayloadAndCrossOrigin(t *testing.T) {
	server := newLibraryAPIServer(t, &fakeRepository{}, &syndicationAPIRepository{}, Options{})
	invalid := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/feeds", strings.NewReader(`{"url":"file:///tmp/feed.xml"}`))
	request.Header.Set("Origin", "http://castdock.test")
	server.Handler().ServeHTTP(invalid, request)
	assertAPIError(t, invalid, http.StatusBadRequest, "invalid_feed_url")

	crossOrigin := httptest.NewRecorder()
	request = httptest.NewRequest(http.MethodPost, "http://castdock.test/api/feeds", strings.NewReader(`{"url":"https://example.com/feed.xml"}`))
	request.Header.Set("Origin", "https://attacker.example")
	server.Handler().ServeHTTP(crossOrigin, request)
	if crossOrigin.Code != http.StatusForbidden {
		t.Fatalf("cross-origin status=%d body=%s", crossOrigin.Code, crossOrigin.Body.String())
	}
	assertAPIError(t, crossOrigin, http.StatusForbidden, "cross_origin_rejected")

	nativeRepository := &syndicationAPIRepository{feed: podcast.Feed{ID: 4, URL: "https://example.com/feed.xml"}}
	nativeServer := newLibraryAPIServer(t, &fakeRepository{}, nativeRepository, Options{})
	nativeRequest := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/feeds", strings.NewReader(`{"url":"https://example.com/feed.xml"}`))
	nativeRequest.Header.Set("X-CastDock-Client", "ios")
	native := httptest.NewRecorder()
	nativeServer.Handler().ServeHTTP(native, nativeRequest)
	if native.Code != http.StatusOK {
		t.Fatalf("native API write: status=%d body=%s", native.Code, native.Body.String())
	}
	legacyRequest := httptest.NewRequest(http.MethodPost, "http://castdock.test/feeds", strings.NewReader("url=https%3A%2F%2Fexample.com%2Ffeed.xml"))
	legacyRequest.Header.Set("X-CastDock-Client", "ios")
	legacy := httptest.NewRecorder()
	nativeServer.Handler().ServeHTTP(legacy, legacyRequest)
	if legacy.Code != http.StatusForbidden {
		t.Fatalf("native legacy write: status=%d body=%s", legacy.Code, legacy.Body.String())
	}
}

func TestAPIFullRefreshReportsStartedAndAlreadyActive(t *testing.T) {
	started := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		once.Do(func() { close(started) })
		<-release
		io.WriteString(w, `<?xml version="1.0"?><rss version="2.0"><channel><title>Refresh</title><link>https://example.com</link><description>Example</description></channel></rss>`)
	}))
	defer feedServer.Close()
	syndicationRepository := &syndicationAPIRepository{feed: podcast.Feed{ID: 4, URL: feedServer.URL}, feeds: []podcast.Feed{{ID: 4, URL: feedServer.URL}}}
	server := newLibraryAPIServer(t, &fakeRepository{}, syndicationRepository, Options{})

	first := postSameOrigin(server, "/api/feeds/refresh", nil)
	if first.Code != http.StatusAccepted || !strings.Contains(first.Body.String(), `"started":true`) {
		t.Fatalf("first refresh: status=%d body=%s", first.Code, first.Body.String())
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("refresh did not start")
	}
	second := postSameOrigin(server, "/api/feeds/refresh", nil)
	if second.Code != http.StatusAccepted || !strings.Contains(second.Body.String(), `"started":false`) {
		t.Fatalf("second refresh: status=%d body=%s", second.Code, second.Body.String())
	}
	close(release)
	server.syndication.WaitForRefreshes()
}

func TestAPIFeedRefreshReturnsStructuredFailure(t *testing.T) {
	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		http.Error(w, "private publisher error", http.StatusInternalServerError)
	}))
	defer feedServer.Close()
	syndicationRepository := &syndicationAPIRepository{feed: podcast.Feed{ID: 5, URL: feedServer.URL}}
	server := newLibraryAPIServer(t, &fakeRepository{}, syndicationRepository, Options{})
	response := postSameOrigin(server, "/api/feeds/5/refresh", nil)
	assertAPIError(t, response, http.StatusBadGateway, "feed_refresh_failed")
	if strings.Contains(response.Body.String(), "private publisher error") {
		t.Fatalf("unsafe refresh detail exposed: %s", response.Body.String())
	}
}

func TestAPIRecentAndArchivePages(t *testing.T) {
	published := time.Date(2026, 11, 20, 12, 0, 0, 0, time.UTC)
	repository := &libraryAPIRepository{fakeRepository: &fakeRepository{}}
	for index := 0; index < 51; index++ {
		repository.recentEpisodes = append(repository.recentEpisodes, podcast.Episode{ID: int64(index + 1), Title: "Recent", PublishedAt: &published, DescriptionHTML: `<p>safe</p><script>bad()</script>`, FeedPlaybackSpeed: 1})
	}
	for index := 0; index < 101; index++ {
		repository.stateEpisodes = append(repository.stateEpisodes, podcast.Episode{ID: int64(index + 1), Title: "Archived", State: podcast.EpisodeStateArchived, FeedPlaybackSpeed: 1})
	}
	server := newLibraryAPIServer(t, repository, nil, Options{})

	recent := httptest.NewRecorder()
	server.Handler().ServeHTTP(recent, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/recent?page=2", nil))
	if recent.Code != http.StatusOK || repository.recentSearch != "" || repository.recentLimit != 51 || repository.recentOffset != 50 || !strings.Contains(recent.Body.String(), `"hasPrevious":true`) || !strings.Contains(recent.Body.String(), `"hasNext":true`) || strings.Count(recent.Body.String(), `"id":`) != 50 || strings.Contains(recent.Body.String(), "bad()") {
		t.Fatalf("recent: status=%d query=%d/%d body=%s", recent.Code, repository.recentLimit, repository.recentOffset, recent.Body.String())
	}

	filtered := httptest.NewRecorder()
	server.Handler().ServeHTTP(filtered, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/recent?q=%20needle%20", nil))
	if filtered.Code != http.StatusOK || repository.recentSearch != "needle" || repository.recentOffset != 0 {
		t.Fatalf("filtered recent: status=%d search=%q offset=%d body=%s", filtered.Code, repository.recentSearch, repository.recentOffset, filtered.Body.String())
	}
	tooLong := httptest.NewRecorder()
	server.Handler().ServeHTTP(tooLong, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/recent?q="+strings.Repeat("x", 201), nil))
	if tooLong.Code != http.StatusBadRequest || !strings.Contains(tooLong.Body.String(), "invalid_search") {
		t.Fatalf("long recent search: status=%d body=%s", tooLong.Code, tooLong.Body.String())
	}

	archive := httptest.NewRecorder()
	server.Handler().ServeHTTP(archive, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/archive?q=%20needle%20&page=1", nil))
	if archive.Code != http.StatusOK || repository.state != podcast.EpisodeStateArchived || repository.search != "needle" || repository.stateLimit != 101 || repository.stateOffset != 0 || !strings.Contains(archive.Body.String(), `"hasNext":true`) || strings.Count(archive.Body.String(), `"id":`) != 100 {
		t.Fatalf("archive: status=%d state=%q search=%q query=%d/%d body=%s", archive.Code, repository.state, repository.search, repository.stateLimit, repository.stateOffset, archive.Body.String())
	}

	repository.recentEpisodes = nil
	empty := httptest.NewRecorder()
	server.Handler().ServeHTTP(empty, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/recent", nil))
	if empty.Code != http.StatusOK || !strings.Contains(empty.Body.String(), `"items":[]`) || !strings.Contains(empty.Body.String(), `"hasNext":false`) {
		t.Fatalf("empty recent: status=%d body=%s", empty.Code, empty.Body.String())
	}
}

func TestAPIEpisodeTitleSearch(t *testing.T) {
	repository := &libraryAPIRepository{fakeRepository: &fakeRepository{}}
	for index := 0; index < 51; index++ {
		repository.searchEpisodes = append(repository.searchEpisodes, podcast.Episode{ID: int64(index + 1), Title: "Needle", State: podcast.EpisodeStateInbox, FeedPlaybackSpeed: 1})
	}
	server := newLibraryAPIServer(t, repository, nil, Options{})

	search := httptest.NewRecorder()
	server.Handler().ServeHTTP(search, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/search?q=%20needle%20&page=2", nil))
	if search.Code != http.StatusOK || repository.titleSearch != "needle" || repository.searchLimit != 51 || repository.searchOffset != 50 || !strings.Contains(search.Body.String(), `"hasNext":true`) || !strings.Contains(search.Body.String(), `"hasPrevious":true`) || strings.Count(search.Body.String(), `"id":`) != 50 {
		t.Fatalf("search: status=%d search=%q query=%d/%d body=%s", search.Code, repository.titleSearch, repository.searchLimit, repository.searchOffset, search.Body.String())
	}

	calls := repository.searchCalls
	for _, query := range []string{"", "?q=%20%20", "?q=" + strings.Repeat("a", 201), "?q=x&page=0"} {
		invalid := httptest.NewRecorder()
		server.Handler().ServeHTTP(invalid, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/episodes/search"+query, nil))
		if invalid.Code != http.StatusBadRequest {
			t.Fatalf("search %q: status=%d body=%s", query, invalid.Code, invalid.Body.String())
		}
	}
	if repository.searchCalls != calls {
		t.Fatalf("invalid searches reached the repository %d times", repository.searchCalls-calls)
	}
}

func TestAPILibraryImportCountsAndLimits(t *testing.T) {
	validFeed := `<?xml version="1.0"?><rss version="2.0"><channel><title>Imported</title><link>https://example.com</link><description>Example</description></channel></rss>`
	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, validFeed) }))
	defer feedServer.Close()
	failingServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { http.Error(w, "failed", http.StatusInternalServerError) }))
	defer failingServer.Close()
	syndicationRepository := &syndicationAPIRepository{results: []syndicationAddResult{
		{feed: podcast.Feed{ID: 8, URL: feedServer.URL}, created: true},
		{feed: podcast.Feed{ID: 9, URL: "https://example.com/existing.xml"}, created: false},
		{feed: podcast.Feed{ID: 10, URL: failingServer.URL}, created: true},
	}}
	server := newLibraryAPIServer(t, &fakeRepository{}, syndicationRepository, Options{MaxOPMLBytes: 2048, MaxOPMLFeeds: 3})
	document := `<?xml version="1.0"?><opml version="2.0"><body><outline type="rss" xmlUrl="` + feedServer.URL + `"/><outline type="rss" xmlUrl="https://example.com/existing.xml"/><outline type="rss" xmlUrl="` + failingServer.URL + `"/></body></opml>`
	response := postMultipartOPML(t, server, document)
	if response.Code != http.StatusAccepted {
		t.Fatalf("import: status=%d body=%s", response.Code, response.Body.String())
	}
	accepted := decodeImport(t, response.Body.Bytes())
	if accepted.State != "running" || accepted.Total != 3 || accepted.Imported != 2 || accepted.Skipped != 1 || accepted.Failed != 0 {
		t.Fatalf("accepted import = %+v", accepted)
	}
	finished := waitForImportFinished(t, server)
	if finished.ID != accepted.ID || finished.State != "completed" || finished.Processed != 3 || finished.Imported != 2 || finished.Skipped != 1 || finished.Refreshed != 1 || finished.Failed != 1 || finished.FinishedAt == nil {
		t.Fatalf("finished import = %+v", finished)
	}
	if len(finished.Failures) != 1 || finished.Failures[0].URL != failingServer.URL || finished.Failures[0].Message == "" {
		t.Fatalf("import failures = %+v", finished.Failures)
	}

	tooManyServer := newLibraryAPIServer(t, &fakeRepository{}, syndicationRepository, Options{MaxOPMLBytes: 2048, MaxOPMLFeeds: 1})
	tooMany := postMultipartOPML(t, tooManyServer, `<?xml version="1.0"?><opml version="2.0"><body><outline type="rss" xmlUrl="https://example.com/1"/><outline type="rss" xmlUrl="https://example.com/2"/></body></opml>`)
	assertAPIError(t, tooMany, http.StatusBadRequest, "opml_feed_limit_exceeded")

	tinyServer := newLibraryAPIServer(t, &fakeRepository{}, syndicationRepository, Options{MaxOPMLBytes: 32, MaxOPMLFeeds: 3})
	tooLarge := postMultipartOPML(t, tinyServer, document)
	assertAPIError(t, tooLarge, http.StatusRequestEntityTooLarge, "opml_too_large")
}

func TestAPILibraryImportAcceptsBeforeFetchingAndReportsProgress(t *testing.T) {
	fetchStarted := make(chan struct{})
	releaseFetch := make(chan struct{})
	var startOnce sync.Once
	feedServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		startOnce.Do(func() { close(fetchStarted) })
		<-releaseFetch
		io.WriteString(w, `<?xml version="1.0"?><rss version="2.0"><channel><title>Slow</title><link>https://example.com</link><description>Example</description></channel></rss>`)
	}))
	defer feedServer.Close()
	defer func() {
		select {
		case <-releaseFetch:
		default:
			close(releaseFetch)
		}
	}()
	syndicationRepository := &syndicationAPIRepository{results: []syndicationAddResult{
		{feed: podcast.Feed{ID: 8, URL: feedServer.URL}, created: true},
		{feed: podcast.Feed{ID: 9, URL: "https://example.com/existing.xml"}, created: false},
	}}
	server := newLibraryAPIServer(t, &fakeRepository{}, syndicationRepository, Options{MaxOPMLBytes: 2048, MaxOPMLFeeds: 3})

	before := httptest.NewRecorder()
	server.Handler().ServeHTTP(before, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/library/import", nil))
	if before.Code != http.StatusOK || strings.TrimSpace(before.Body.String()) != "{}" {
		t.Fatalf("status before import: status=%d body=%s", before.Code, before.Body.String())
	}

	document := `<?xml version="1.0"?><opml version="2.0"><body><outline type="rss" xmlUrl="` + feedServer.URL + `"/><outline type="rss" xmlUrl="https://example.com/existing.xml"/></body></opml>`
	accepted := postMultipartOPML(t, server, document)
	if accepted.Code != http.StatusAccepted {
		t.Fatalf("import: status=%d body=%s", accepted.Code, accepted.Body.String())
	}
	select {
	case <-fetchStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("first feed fetch did not start in the background")
	}

	running := currentImport(t, server)
	if running.State != "running" || running.Total != 2 || running.Processed != 1 || running.Skipped != 1 || running.FinishedAt != nil {
		t.Fatalf("running import = %+v", running)
	}
	busy := postMultipartOPML(t, server, document)
	assertAPIError(t, busy, http.StatusConflict, "import_in_progress")

	close(releaseFetch)
	finished := waitForImportFinished(t, server)
	if finished.State != "completed" || finished.Processed != 2 || finished.Refreshed != 1 || finished.Failed != 0 {
		t.Fatalf("finished import = %+v", finished)
	}
}

func decodeImport(t *testing.T, body []byte) apiImport {
	t.Helper()
	var job apiImport
	if err := json.Unmarshal(body, &job); err != nil {
		t.Fatalf("decode import: %v; body=%s", err, body)
	}
	return job
}

func currentImport(t *testing.T, server *Server) apiImport {
	t.Helper()
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/library/import", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("import status: status=%d body=%s", response.Code, response.Body.String())
	}
	var status apiImportStatusResponse
	if err := json.Unmarshal(response.Body.Bytes(), &status); err != nil || status.Job == nil {
		t.Fatalf("decode import status: %v; body=%s", err, response.Body.String())
	}
	return *status.Job
}

func waitForImportFinished(t *testing.T, server *Server) apiImport {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		job := currentImport(t, server)
		if job.State != "running" {
			return job
		}
		if time.Now().After(deadline) {
			t.Fatalf("import still running: %+v", job)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestAPILibraryExportDownloadsValidOPML(t *testing.T) {
	server := newLibraryAPIServer(t, &fakeRepository{feeds: []podcast.Feed{{Title: "First", URL: "https://example.com/one.xml"}, {Title: "Second", URL: "https://example.com/two.xml"}}}, nil, Options{})
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/library/export.opml", nil))
	if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "text/x-opml; charset=utf-8" || !strings.Contains(response.Header().Get("Content-Disposition"), `attachment; filename="castdock-subscriptions-`) {
		t.Fatalf("export: status=%d headers=%v body=%s", response.Code, response.Header(), response.Body.String())
	}
	urls, err := syndication.ParseOPML(strings.NewReader(response.Body.String()))
	if err != nil || len(urls) != 2 {
		t.Fatalf("exported URLs=%#v error=%v", urls, err)
	}
}

func TestOpenAPILibrarySecurityErrorsUseStructuredAPIError(t *testing.T) {
	contents, err := apidocs.Files.ReadFile("openapi.yaml")
	if err != nil {
		t.Fatalf("read OpenAPI document: %v", err)
	}
	type responseReference struct {
		Ref string `yaml:"$ref"`
	}
	var document struct {
		Paths map[string]map[string]struct {
			Responses map[string]responseReference `yaml:"responses"`
		} `yaml:"paths"`
		Components struct {
			Responses map[string]struct {
				Content map[string]struct {
					Schema responseReference `yaml:"schema"`
				} `yaml:"content"`
			} `yaml:"responses"`
			Schemas map[string]struct {
				Required   []string `yaml:"required"`
				Properties map[string]struct {
					Required   []string `yaml:"required"`
					Properties map[string]struct {
						Type string `yaml:"type"`
					} `yaml:"properties"`
				} `yaml:"properties"`
			} `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(contents, &document); err != nil {
		t.Fatalf("parse OpenAPI document: %v", err)
	}

	const unauthorized = "#/components/responses/UnauthorizedAPIError"
	for _, operation := range [][2]string{
		{"/api/feeds", "get"}, {"/api/feeds", "post"}, {"/api/feeds/refresh", "post"},
		{"/api/feeds/{id}", "get"}, {"/api/feeds/{id}/refresh", "post"},
		{"/api/episodes/recent", "get"}, {"/api/episodes/archive", "get"}, {"/api/episodes/search", "get"},
		{"/api/library/import", "post"}, {"/api/library/export.opml", "get"},
	} {
		if got := document.Paths[operation[0]][operation[1]].Responses["401"].Ref; got != unauthorized {
			t.Errorf("%s %s 401 ref = %q, want %q", operation[1], operation[0], got, unauthorized)
		}
	}

	const crossOrigin = "#/components/responses/CrossOriginAPIError"
	for _, path := range []string{"/api/feeds", "/api/feeds/refresh", "/api/feeds/{id}/refresh", "/api/library/import"} {
		if got := document.Paths[path]["post"].Responses["403"].Ref; got != crossOrigin {
			t.Errorf("POST %s 403 ref = %q, want %q", path, got, crossOrigin)
		}
	}

	const apiError = "#/components/schemas/APIError"
	for _, name := range []string{"UnauthorizedAPIError", "CrossOriginAPIError"} {
		if got := document.Components.Responses[name].Content["application/json"].Schema.Ref; got != apiError {
			t.Errorf("component response %s schema ref = %q, want %q", name, got, apiError)
		}
	}
	errorSchema := document.Components.Schemas["APIError"]
	if len(errorSchema.Required) != 1 || errorSchema.Required[0] != "error" || len(errorSchema.Properties) != 1 {
		t.Fatalf("APIError required fields = %#v, want [error]", errorSchema.Required)
	}
	nested := errorSchema.Properties["error"]
	if len(nested.Required) != 2 || nested.Required[0] != "code" || nested.Required[1] != "message" || len(nested.Properties) != 2 || nested.Properties["code"].Type != "string" || nested.Properties["message"].Type != "string" {
		t.Fatalf("APIError.error schema does not match {code:string,message:string}: %#v", nested)
	}
}

func postSameOrigin(server *Server, path string, body io.Reader) *httptest.ResponseRecorder {
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test"+path, body)
	request.Header.Set("Origin", "http://castdock.test")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	return response
}

func postMultipartOPML(t *testing.T, server *Server, document string) *httptest.ResponseRecorder {
	t.Helper()
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("opml", "subscriptions.opml")
	if err != nil {
		t.Fatalf("CreateFormFile() error = %v", err)
	}
	if _, err := io.Copy(part, strings.NewReader(document)); err != nil {
		t.Fatalf("write OPML: %v", err)
	}
	if err := writer.Close(); err != nil {
		t.Fatalf("close multipart writer: %v", err)
	}
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/library/import", &body)
	request.Header.Set("Origin", "http://castdock.test")
	request.Header.Set("Content-Type", writer.FormDataContentType())
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	return response
}

func assertAPIError(t *testing.T, response *httptest.ResponseRecorder, status int, code string) {
	t.Helper()
	if response.Code != status {
		t.Fatalf("status=%d, want %d, body=%s", response.Code, status, response.Body.String())
	}
	var payload struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode API error: %v; body=%s", err, response.Body.String())
	}
	if payload.Error.Code != code || payload.Error.Message == "" {
		t.Fatalf("API error=%#v, want code %q", payload.Error, code)
	}
}

var _ Repository = (*libraryAPIRepository)(nil)
var _ syndication.Repository = (*syndicationAPIRepository)(nil)
