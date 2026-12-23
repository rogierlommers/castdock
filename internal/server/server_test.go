package server

import (
	"bytes"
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
	"github.com/rlommers/castdock/internal/playback"
	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/storage"
)

type fakeRepository struct {
	saved          playback.State
	saveErr        error
	advanceQueue   bool
	next           podcast.Episode
	stateID        int64
	state          podcast.EpisodeState
	queued         []podcast.Episode
	inbox          []podcast.Episode
	recent         []podcast.Episode
	history        []podcast.Episode
	historyLimit   int
	feeds          []podcast.Feed
	feed           podcast.Feed
	episode        podcast.Episode
	nowPlaying     podcast.Episode
	reorderID      int64
	reorderTarget  int
	playedID       int64
	playedAt       time.Time
	speedFeedID    int64
	playbackSpeed  float64
	statistics     podcast.LibraryStatistics
	queueID        int64
	queueTarget    *int
	queueErr       error
	chapters       podcast.EpisodeChapters
	chaptersErr    error
	deletedFeed    int64
	deleteErr      error
	savedPodcasts  []podcast.SavedPodcast
	savePodcast    podcast.SavedPodcast
	saveCreated    bool
	savePodcastErr error
	removedSaved   int64
	removeSavedErr error
}

func (f *fakeRepository) ListSavedPodcasts(context.Context) ([]podcast.SavedPodcast, error) {
	return f.savedPodcasts, nil
}

func (f *fakeRepository) SavePodcast(_ context.Context, saved podcast.SavedPodcast) (podcast.SavedPodcast, bool, error) {
	f.savePodcast = saved
	if f.savePodcastErr != nil {
		return podcast.SavedPodcast{}, false, f.savePodcastErr
	}
	saved.ID = 7
	saved.SavedAt = time.Date(2026, 12, 23, 9, 30, 0, 0, time.UTC)
	return saved, f.saveCreated, nil
}

func (f *fakeRepository) DeleteSavedPodcast(_ context.Context, id int64) error {
	f.removedSaved = id
	return f.removeSavedErr
}

func (f *fakeRepository) DeleteFeed(_ context.Context, id int64) error {
	f.deletedFeed = id
	return f.deleteErr
}

func (f *fakeRepository) EpisodeChapters(context.Context, int64) (podcast.EpisodeChapters, error) {
	return f.chapters, f.chaptersErr
}

func (f *fakeRepository) Health(context.Context) error                      { return nil }
func (f *fakeRepository) ListFeeds(context.Context) ([]podcast.Feed, error) { return f.feeds, nil }
func (f *fakeRepository) RecentEpisodes(context.Context, string, int, int) ([]podcast.Episode, error) {
	return f.recent, nil
}
func (f *fakeRepository) PlayHistoryEpisodes(_ context.Context, limit int) ([]podcast.Episode, error) {
	f.historyLimit = limit
	return f.history, nil
}
func (f *fakeRepository) InboxEpisodes(context.Context) ([]podcast.Episode, error) {
	return f.inbox, nil
}
func (f *fakeRepository) Feed(context.Context, int64) (podcast.Feed, error) {
	return f.feed, nil
}
func (f *fakeRepository) EpisodesForFeed(context.Context, int64, int, int) ([]podcast.Episode, error) {
	return nil, nil
}
func (f *fakeRepository) EpisodesByState(context.Context, podcast.EpisodeState, string, int, int) ([]podcast.Episode, error) {
	return nil, nil
}
func (f *fakeRepository) SearchEpisodes(context.Context, string, int, int) ([]podcast.Episode, error) {
	return nil, nil
}
func (f *fakeRepository) QueuedEpisodes(context.Context) ([]podcast.Episode, error) {
	return f.queued, nil
}
func (f *fakeRepository) CurrentPlayingEpisode(context.Context) (podcast.Episode, error) {
	if f.nowPlaying.ID == 0 {
		return podcast.Episode{}, storage.ErrNotFound
	}
	return f.nowPlaying, nil
}
func (f *fakeRepository) NextQueuedEpisode(context.Context) (podcast.Episode, error) {
	if f.next.ID == 0 {
		return podcast.Episode{}, storage.ErrNotFound
	}
	return f.next, nil
}
func (f *fakeRepository) Episode(context.Context, int64) (podcast.Episode, error) {
	return f.episode, nil
}
func (f *fakeRepository) SetEpisodeState(_ context.Context, id int64, state podcast.EpisodeState) error {
	f.stateID = id
	f.state = state
	return nil
}
func (f *fakeRepository) QueueEpisode(_ context.Context, id int64, target *int) error {
	f.queueID = id
	f.queueTarget = target
	return f.queueErr
}
func (f *fakeRepository) ReorderQueuedEpisode(_ context.Context, id int64, target int) error {
	f.reorderID = id
	f.reorderTarget = target
	return nil
}
func (f *fakeRepository) MarkEpisodePlayed(_ context.Context, id int64, clientUpdatedAt time.Time) error {
	f.playedID = id
	f.playedAt = clientUpdatedAt
	return nil
}
func (f *fakeRepository) SavePlayback(_ context.Context, state playback.State) (bool, error) {
	f.saved = state
	return f.advanceQueue, f.saveErr
}
func (f *fakeRepository) LibraryStatistics(context.Context) (podcast.LibraryStatistics, error) {
	return f.statistics, nil
}
func (f *fakeRepository) UpdateFeedPlaybackSpeed(_ context.Context, id int64, speed float64) error {
	f.speedFeedID = id
	f.playbackSpeed = speed
	return nil
}

func newTestServer(t *testing.T, repository Repository) *Server {
	t.Helper()
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	server, err := New(repository, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	return server
}

func TestNativeAPIUpdateFeedPlaybackSpeed(t *testing.T) {
	repository := &fakeRepository{}
	server := newTestServer(t, repository)
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/feeds/7/playback-options", strings.NewReader(`{"playbackSpeed":1.75}`))
	request.Header.Set("X-CastDock-Client", "ios")
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNoContent || repository.speedFeedID != 7 || repository.playbackSpeed != 1.75 {
		t.Fatalf("status=%d speed update=%d/%v body=%s", response.Code, repository.speedFeedID, repository.playbackSpeed, response.Body.String())
	}
}

func TestAPIUnsubscribeFeed(t *testing.T) {
	repository := &fakeRepository{}
	server := newTestServer(t, repository)
	request := httptest.NewRequest(http.MethodDelete, "http://castdock.test/api/feeds/7", nil)
	request.Header.Set("X-CastDock-Client", "ios")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNoContent || repository.deletedFeed != 7 {
		t.Fatalf("status=%d deleted=%d body=%s", response.Code, repository.deletedFeed, response.Body.String())
	}
}

func TestAPIUnsubscribeFeedReportsMissingFeed(t *testing.T) {
	server := newTestServer(t, &fakeRepository{deleteErr: storage.ErrNotFound})
	request := httptest.NewRequest(http.MethodDelete, "http://castdock.test/api/feeds/7", nil)
	request.Header.Set("X-CastDock-Client", "ios")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNotFound || !strings.Contains(response.Body.String(), "feed_not_found") {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
}

func TestAPIUnsubscribeFeedRejectsCrossSiteWrites(t *testing.T) {
	repository := &fakeRepository{}
	server := newTestServer(t, repository)
	request := httptest.NewRequest(http.MethodDelete, "http://castdock.test/api/feeds/7", nil)
	request.Header.Set("Sec-Fetch-Site", "cross-site")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden || repository.deletedFeed != 0 {
		t.Fatalf("status=%d deleted=%d", response.Code, repository.deletedFeed)
	}
}

func TestNativeAPIUpdateFeedPlaybackSpeedRejectsInvalidPayload(t *testing.T) {
	for _, body := range []string{`{}`, `{"playbackSpeed":3.5}`, `{"playbackSpeed":1.5,"unexpected":true}`} {
		t.Run(body, func(t *testing.T) {
			server := newTestServer(t, &fakeRepository{})
			request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/feeds/7/playback-options", strings.NewReader(body))
			request.Header.Set("X-CastDock-Client", "ios")
			request.Header.Set("Content-Type", "application/json")
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, request)
			if response.Code != http.StatusBadRequest {
				t.Fatalf("status=%d, want %d, body=%s", response.Code, http.StatusBadRequest, response.Body.String())
			}
		})
	}
}

func TestSharedHomeAPIUsesCanonicalEpisodeState(t *testing.T) {
	position := 1
	repository := &fakeRepository{
		inbox: []podcast.Episode{{
			ID: 31, FeedID: 4, FeedTitle: "Inbox podcast", FeedImageURL: "https://example.com/feed.jpg",
			Title: "Inbox API episode", DescriptionHTML: `<ul><li>First</li></ul><p><a href="https://example.com">Details</a></p><script>bad()</script>`, State: podcast.EpisodeStateInbox, FeedPlaybackSpeed: 1.5,
		}},
		queued: []podcast.Episode{{
			ID: 32, FeedID: 5, FeedTitle: "Queue podcast", ImageURL: "https://example.com/episode.jpg",
			Title: "Queued API episode", State: podcast.EpisodeStateQueued, QueuePosition: &position,
			EnclosureURL: "https://example.com/audio.mp3", PositionSeconds: 42, FeedPlaybackSpeed: 1.25,
		}},
	}
	server := newTestServer(t, repository)
	request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/home", nil)
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusOK || response.Header().Get("Content-Type") != "application/json" {
		t.Fatalf("status=%d content-type=%q body=%s", response.Code, response.Header().Get("Content-Type"), response.Body.String())
	}
	for _, expected := range []string{`"inbox"`, `"upNext"`, `"Inbox API episode"`, `"imageUrl":"https://example.com/feed.jpg"`, `"playbackSpeed":1.5`, `"queuePosition":1`, `"positionSeconds":42`} {
		if !strings.Contains(response.Body.String(), expected) {
			t.Fatalf("home API missing %q: %s", expected, response.Body.String())
		}
	}
	var home apiHomeResponse
	if err := json.Unmarshal(response.Body.Bytes(), &home); err != nil {
		t.Fatalf("decode home API response: %v", err)
	}
	if got := home.Inbox[0].DescriptionHTML; !strings.Contains(got, "<ul><li>First</li></ul>") || !strings.Contains(got, `href="https://example.com"`) || strings.Contains(got, "<script") || strings.Contains(got, "bad()") {
		t.Fatalf("descriptionHtml was not safely preserved: %q", got)
	}
}

func TestNativeAPIWriteUsesClientHeaderWithoutBrowserOrigin(t *testing.T) {
	repository := &fakeRepository{}
	server := newTestServer(t, repository)
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/episodes/42/queue", nil)
	request.Header.Set("X-CastDock-Client", "ios")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNoContent || repository.queueID != 42 || repository.queueTarget != nil {
		t.Fatalf("status=%d queue=%d/%v body=%s", response.Code, repository.queueID, repository.queueTarget, response.Body.String())
	}
}

func TestQueueEpisodeAcceptsTransactionalPlacement(t *testing.T) {
	repository := &fakeRepository{}
	server := newTestServer(t, repository)
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/episodes/42/queue", strings.NewReader(`{"targetPosition":1}`))
	request.Header.Set("Origin", "http://castdock.test")
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNoContent || repository.queueID != 42 || repository.queueTarget == nil || *repository.queueTarget != 1 {
		t.Fatalf("status=%d queue=%d/%v body=%s", response.Code, repository.queueID, repository.queueTarget, response.Body.String())
	}
}

func TestQueueEpisodeRejectsInvalidPlacementWithoutRepositoryCall(t *testing.T) {
	for _, body := range []string{`{}`, `{"targetPosition":0}`, `{"targetPosition":1,"extra":true}`, `{"targetPosition":1} {}`} {
		t.Run(body, func(t *testing.T) {
			repository := &fakeRepository{}
			server := newTestServer(t, repository)
			request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/episodes/42/queue", strings.NewReader(body))
			request.Header.Set("Origin", "http://castdock.test")
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, request)
			if response.Code != http.StatusBadRequest || repository.queueID != 0 || response.Header().Get("Content-Type") != "application/json" || !strings.Contains(response.Body.String(), `"code":"invalid_queue_placement"`) {
				t.Fatalf("status=%d queueID=%d content-type=%q body=%s", response.Code, repository.queueID, response.Header().Get("Content-Type"), response.Body.String())
			}
		})
	}
}

func TestQueueEpisodeReturnsStructuredNotFound(t *testing.T) {
	repository := &fakeRepository{queueErr: storage.ErrNotFound}
	server := newTestServer(t, repository)
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/episodes/42/queue", nil)
	request.Header.Set("X-CastDock-Client", "ios")
	response := httptest.NewRecorder()

	server.Handler().ServeHTTP(response, request)

	if response.Code != http.StatusNotFound || response.Header().Get("Content-Type") != "application/json" || !strings.Contains(response.Body.String(), `"code":"episode_not_found"`) {
		t.Fatalf("status=%d content-type=%q body=%s", response.Code, response.Header().Get("Content-Type"), response.Body.String())
	}
}

func TestNetworkEventStoreRetainsLatestFiftyEvents(t *testing.T) {
	store := &networkEventStore{}
	for index := 0; index <= networkEventLimit; index++ {
		store.record(networkEvent{Status: index})
	}

	events := store.recent()
	if len(events) != networkEventLimit {
		t.Fatalf("event count = %d, want %d", len(events), networkEventLimit)
	}
	if events[0].Status != networkEventLimit || events[len(events)-1].Status != 1 {
		t.Fatalf("retained statuses run from %d to %d, want %d to 1", events[0].Status, events[len(events)-1].Status, networkEventLimit)
	}
}

func TestNetworkEventStoreNotifiesSubscribers(t *testing.T) {
	store := &networkEventStore{}
	updates, unsubscribe := store.subscribe()
	defer unsubscribe()
	store.record(networkEvent{Description: "Home synchronized"})
	select {
	case <-updates:
	default:
		t.Fatal("subscriber was not notified")
	}
}

func TestMiddlewareRejectsCrossOriginWrite(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/queue/reorder", strings.NewReader(`{"episodeId":1,"targetPosition":1}`))
	request.Header.Set("Origin", "https://attacker.example")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusForbidden)
	}
}

func TestMiddlewareRejectsCrossSiteFetchMetadata(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	request := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/queue/reorder", strings.NewReader(`{"episodeId":1,"targetPosition":1}`))
	request.Header.Set("Origin", "http://localhost:8080")
	request.Header.Set("Sec-Fetch-Site", "cross-site")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusForbidden)
	}
}

func TestMiddlewareAcceptsSameOriginFetchMetadataWithoutOriginHeaders(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	request := httptest.NewRequest(http.MethodPost, "http://localhost:8080/api/queue/reorder", strings.NewReader(`{"episodeId":1,"targetPosition":1}`))
	request.Header.Set("Sec-Fetch-Site", "same-origin")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNoContent {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
}

func TestMiddlewareAcceptsSameSiteWhenExactOriginMatches(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	request := httptest.NewRequest(http.MethodPost, "http://services.hake-cod.ts.net:7007/api/queue/reorder", strings.NewReader(`{"episodeId":1,"targetPosition":1}`))
	request.Header.Set("Origin", "http://services.hake-cod.ts.net:7007")
	request.Header.Set("Sec-Fetch-Site", "same-site")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNoContent {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
}

func TestMiddlewareAcceptsExactSameOriginRefererFallback(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	request := httptest.NewRequest(http.MethodPost, "http://services.hake-cod.ts.net:7007/api/queue/reorder", strings.NewReader(`{"episodeId":1,"targetPosition":1}`))
	request.Header.Set("Referer", "http://services.hake-cod.ts.net:7007/listen")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNoContent {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
}

func TestMiddlewareRejectsSameSiteWhenOriginHostDiffers(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	request := httptest.NewRequest(http.MethodPost, "http://services.hake-cod.ts.net:7007/api/queue/reorder", strings.NewReader(`{"episodeId":1,"targetPosition":1}`))
	request.Header.Set("Origin", "http://attacker.hake-cod.ts.net:7007")
	request.Header.Set("Sec-Fetch-Site", "same-site")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want %d", response.Code, http.StatusForbidden)
	}
}

func TestSavePlayback(t *testing.T) {
	repository := &fakeRepository{}
	var logs bytes.Buffer
	logger := slog.New(slog.NewJSONHandler(&logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	server, err := New(repository, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	body := `{"position":12.5,"duration":60,"completed":false,"playing":true,"clientUpdatedAt":"` + time.Now().UTC().Format(time.RFC3339Nano) + `"}`
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/episodes/42/playback", strings.NewReader(body))
	request.Header.Set("Origin", "http://castdock.test")
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	if repository.saved.EpisodeID != 42 || repository.saved.Position != 12.5 || !repository.saved.Playing {
		t.Fatalf("saved state = %+v", repository.saved)
	}
	if !strings.Contains(logs.String(), `"msg":"playback position saved"`) || !strings.Contains(logs.String(), `"episode_id":42`) {
		t.Fatalf("playback log missing event fields: %s", logs.String())
	}
	if strings.Contains(logs.String(), `"msg":"http request"`) {
		t.Fatalf("access log emitted while disabled: %s", logs.String())
	}
}

func TestAccessLogCanBeEnabledIndependently(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, &slog.HandlerOptions{Level: slog.LevelInfo}))
	server, err := New(&fakeRepository{}, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10, AccessLog: true})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	request := httptest.NewRequest(http.MethodGet, "http://castdock.test/", nil)
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	for _, expected := range []string{`msg="http request"`, `method=GET`, `path=/`, `status=200`, `response_bytes=`} {
		if !strings.Contains(logs.String(), expected) {
			t.Fatalf("access log missing %q: %s", expected, logs.String())
		}
	}
}

func TestAuthenticationLeavesSPAShellAndHealthPublicAndProtectsAPIsAndSwagger(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	server, err := New(&fakeRepository{}, nil, logger, Options{
		MaxOPMLBytes: 1024, MaxOPMLFeeds: 10,
		Authentication: authn.New("listener", "password", time.Hour),
	})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	healthRequest := httptest.NewRequest(http.MethodGet, "http://castdock.test/healthz", nil)
	healthResponse := httptest.NewRecorder()
	server.Handler().ServeHTTP(healthResponse, healthRequest)
	if healthResponse.Code != http.StatusOK {
		t.Fatalf("health status = %d", healthResponse.Code)
	}
	shellResponse := httptest.NewRecorder()
	server.Handler().ServeHTTP(shellResponse, httptest.NewRequest(http.MethodGet, "http://castdock.test/library", nil))
	if shellResponse.Code != http.StatusOK || !strings.Contains(shellResponse.Body.String(), `<div id="root"></div>`) {
		t.Fatalf("public shell status=%d body=%s", shellResponse.Code, shellResponse.Body.String())
	}
	csp := shellResponse.Header().Get("Content-Security-Policy")
	for _, expected := range []string{"style-src 'self'", "script-src 'self'", "img-src 'self' data: http: https:", "media-src http: https:"} {
		if !strings.Contains(csp, expected) {
			t.Fatalf("SPA CSP missing %q: %s", expected, csp)
		}
	}
	if strings.Contains(csp, "'unsafe-inline'") {
		t.Fatalf("SPA CSP permits inline content: %s", csp)
	}
	apiRequest := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/queue/reorder", strings.NewReader(`{"episodeId":1,"targetPosition":1}`))
	apiRequest.Header.Set("Origin", "http://castdock.test")
	apiResponse := httptest.NewRecorder()
	server.Handler().ServeHTTP(apiResponse, apiRequest)
	if apiResponse.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated API status = %d", apiResponse.Code)
	}
	swaggerResponse := httptest.NewRecorder()
	server.Handler().ServeHTTP(swaggerResponse, httptest.NewRequest(http.MethodGet, "http://castdock.test/swagger/index.html", nil))
	if swaggerResponse.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated Swagger status=%d", swaggerResponse.Code)
	}
}

func TestNativeAPISessionCreatesAuthenticatedCookie(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	authentication := authn.New("listener", "password", time.Hour)
	server, err := New(&fakeRepository{}, nil, logger, Options{
		MaxOPMLBytes: 1024, MaxOPMLFeeds: 10, Authentication: authentication,
	})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/session", strings.NewReader(`{"username":"listener","password":"password"}`))
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("X-CastDock-Client", "ios")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNoContent {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	cookies := response.Result().Cookies()
	valid, validationErr := authentication.Valid(context.Background(), cookies[0].Value)
	if len(cookies) != 1 || cookies[0].Name != sessionCookieName || validationErr != nil || !valid {
		t.Fatalf("API session cookies = %#v", cookies)
	}
}

func TestNativeAPISessionLogoutRemainsNoContent(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	authentication := authn.New("listener", "password", time.Hour)
	server, err := New(&fakeRepository{}, nil, logger, Options{
		MaxOPMLBytes: 1024, MaxOPMLFeeds: 10, Authentication: authentication,
	})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	token, err := authentication.CreateSession(context.Background())
	if err != nil {
		t.Fatalf("CreateSession() error = %v", err)
	}
	request := httptest.NewRequest(http.MethodDelete, "http://castdock.test/api/session", nil)
	request.Header.Set("X-CastDock-Client", "ios")
	request.AddCookie(&http.Cookie{Name: sessionCookieName, Value: token})
	response := httptest.NewRecorder()

	server.Handler().ServeHTTP(response, request)

	valid, validationErr := authentication.Valid(context.Background(), token)
	if response.Code != http.StatusNoContent || validationErr != nil || valid {
		t.Fatalf("status=%d valid=%v validationErr=%v body=%s", response.Code, valid, validationErr, response.Body.String())
	}
}

func TestSavePlaybackPreservesClientTimestamp(t *testing.T) {
	repository := &fakeRepository{}
	server := newTestServer(t, repository)
	clientUpdatedAt := time.Now().UTC().Add(-time.Minute).Truncate(time.Microsecond)
	body := `{"position":12.5,"duration":60,"completed":false,"playing":true,"clientUpdatedAt":"` + clientUpdatedAt.Format(time.RFC3339Nano) + `"}`
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/episodes/42/playback", strings.NewReader(body))
	request.Header.Set("X-CastDock-Client", "ios")
	response := httptest.NewRecorder()

	server.Handler().ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if !repository.saved.ClientUpdatedAt.Equal(clientUpdatedAt) {
		t.Fatalf("saved client timestamp=%s want=%s", repository.saved.ClientUpdatedAt, clientUpdatedAt)
	}
}

func TestCompletedQueuedPlaybackReturnsNextEpisode(t *testing.T) {
	repository := &fakeRepository{advanceQueue: true, next: podcast.Episode{ID: 99}}
	server := newTestServer(t, repository)
	body := `{"position":60,"duration":60,"completed":true,"playing":false,"clientUpdatedAt":"` + time.Now().UTC().Format(time.RFC3339Nano) + `"}`
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/episodes/42/playback", strings.NewReader(body))
	request.Header.Set("Origin", "http://castdock.test")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `"nextEpisodeUrl":"/episodes/99"`) {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
}

func TestReorderQueueEndpoint(t *testing.T) {
	repository := &fakeRepository{}
	server := newTestServer(t, repository)
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/queue/reorder", strings.NewReader(`{"episodeId":42,"targetPosition":3}`))
	request.Header.Set("Origin", "http://castdock.test")
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNoContent || repository.reorderID != 42 || repository.reorderTarget != 3 {
		t.Fatalf("status = %d, reorder = %d/%d, body = %s", response.Code, repository.reorderID, repository.reorderTarget, response.Body.String())
	}
}

func TestSwaggerUIAndOpenAPIDocumentAreServed(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	specRequest := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/openapi.yaml", nil)
	specResponse := httptest.NewRecorder()
	server.Handler().ServeHTTP(specResponse, specRequest)
	if specResponse.Code != http.StatusOK || !strings.Contains(specResponse.Body.String(), "openapi: 3.0.3") {
		t.Fatalf("OpenAPI response: status=%d body=%s", specResponse.Code, specResponse.Body.String())
	}
	uiRequest := httptest.NewRequest(http.MethodGet, "http://castdock.test/swagger/index.html", nil)
	uiResponse := httptest.NewRecorder()
	server.Handler().ServeHTTP(uiResponse, uiRequest)
	if uiResponse.Code != http.StatusOK || !strings.Contains(uiResponse.Body.String(), "openapi.yaml") {
		t.Fatalf("Swagger UI response: status=%d body=%s", uiResponse.Code, uiResponse.Body.String())
	}
	if !strings.Contains(uiResponse.Header().Get("Content-Security-Policy"), "'unsafe-inline'") {
		t.Fatalf("Swagger UI CSP = %q", uiResponse.Header().Get("Content-Security-Policy"))
	}
}

func TestSavePlaybackReportsAMissingEpisodeAsNotFound(t *testing.T) {
	var logs bytes.Buffer
	logger := slog.New(slog.NewTextHandler(&logs, nil))
	server, err := New(&fakeRepository{saveErr: storage.ErrNotFound}, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	body := `{"position":12.5,"duration":60,"completed":false,"playing":true,"clientUpdatedAt":"` + time.Now().UTC().Format(time.RFC3339Nano) + `"}`
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/episodes/42/playback", strings.NewReader(body))
	request.Header.Set("Origin", "http://castdock.test")
	request.Header.Set("Content-Type", "application/json")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusNotFound {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body.String())
	}
	if logs.Len() != 0 {
		t.Fatalf("an unsubscribed episode is not a server error, logged: %s", logs.String())
	}
}
