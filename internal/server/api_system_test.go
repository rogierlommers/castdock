package server

import (
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	apidocs "github.com/rlommers/castdock/api"
	authn "github.com/rlommers/castdock/internal/auth"
	"github.com/rlommers/castdock/internal/podcast"
	"gopkg.in/yaml.v3"
)

type failingValidationSessionStore struct{}

func (failingValidationSessionStore) SaveSession(context.Context, [sha256.Size]byte, authn.Session) error {
	return nil
}

func (failingValidationSessionStore) Session(context.Context, [sha256.Size]byte) (authn.Session, bool, error) {
	return authn.Session{}, false, errors.New("session store unavailable")
}

func (failingValidationSessionStore) RevokeSession(context.Context, [sha256.Size]byte) error {
	return nil
}

func (failingValidationSessionStore) PruneSessions(context.Context, [sha256.Size]byte, time.Time) error {
	return nil
}

type synchronizedStreamRecorder struct {
	mu      sync.Mutex
	header  http.Header
	body    bytes.Buffer
	status  int
	flushes chan struct{}
}

func newSynchronizedStreamRecorder() *synchronizedStreamRecorder {
	return &synchronizedStreamRecorder{header: make(http.Header), status: http.StatusOK, flushes: make(chan struct{}, 10)}
}

func (r *synchronizedStreamRecorder) Header() http.Header { return r.header }

func (r *synchronizedStreamRecorder) WriteHeader(status int) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.status = status
}

func (r *synchronizedStreamRecorder) Write(contents []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.body.Write(contents)
}

func (r *synchronizedStreamRecorder) Flush() {
	select {
	case r.flushes <- struct{}{}:
	default:
	}
}

func (r *synchronizedStreamRecorder) BodyString() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.body.String()
}

func TestAPIHistoryReturnsLatestTwentySanitizedEpisodes(t *testing.T) {
	playedAt := time.Date(2026, 11, 20, 19, 0, 0, 0, time.UTC)
	repository := &fakeRepository{history: []podcast.Episode{{
		ID: 22, FeedID: 4, FeedTitle: "Example podcast", FeedImageURL: "https://example.com/feed.jpg",
		Title: "Recently played", Description: "Plain notes",
		DescriptionHTML: `<p>Safe</p><script>secret()</script>`, State: podcast.EpisodeStateArchived,
		PositionSeconds: 120, PlayedDuration: 600, Completed: true, PlaybackUpdated: &playedAt,
		FeedPlaybackSpeed: 1.25,
	}}}
	server := newTestServer(t, repository)
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/history", nil))

	if response.Code != http.StatusOK || repository.historyLimit != 20 {
		t.Fatalf("status=%d requested limit=%d body=%s", response.Code, repository.historyLimit, response.Body.String())
	}
	var history struct {
		Items []apiEpisodeResponse `json:"items"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &history); err != nil {
		t.Fatalf("decode history: %v", err)
	}
	if len(history.Items) != 1 {
		t.Fatalf("items=%#v", history.Items)
	}
	item := history.Items[0]
	if item.ID != 22 || item.ImageURL != "https://example.com/feed.jpg" || item.State != podcast.EpisodeStateArchived || !item.Completed || item.PlaybackUpdated == nil {
		t.Fatalf("history item=%#v", item)
	}
	if strings.Contains(item.DescriptionHTML, "script") || strings.Contains(item.DescriptionHTML, "secret") {
		t.Fatalf("unsafe show notes=%q", item.DescriptionHTML)
	}
}

func TestAPISystemReturnsExplicitAllowListedData(t *testing.T) {
	startedAt := time.Date(2026, 11, 20, 18, 0, 0, 0, time.UTC)
	latestScan := startedAt.Add(time.Hour)
	repository := &fakeRepository{statistics: podcast.LibraryStatistics{
		FeedCount: 12, EpisodeCount: 345, InboxCount: 4, QueuedCount: 5, ArchivedCount: 336,
		CompletedCount: 120, InProgressCount: 3, DatabaseBytes: 2 << 20, LatestFeedScan: &latestScan,
	}}
	server := newSystemAPITestServer(t, repository, Options{SystemConfig: SystemConfiguration{
		StartedAt: startedAt, ListenAddress: "0.0.0.0:8080", DatabasePath: "./data/castdock.db",
		RefreshInterval: time.Hour, RefreshConcurrency: 4, HTTPTimeout: 20 * time.Second,
		MaxFeedBytes: 32 << 20, MaxOPMLBytes: 5 << 20, MaxOPMLFeeds: 500,
		AllowPrivateFeeds: true, LogLevel: "DEBUG", AccessLogEnabled: true,
		AuthenticationEnabled: true, SessionTTL: 30 * 24 * time.Hour, DiscoveryProvider: "Podcast Index",
		HostCheckEnabled: true, AllowedHosts: []string{"podcasts.example.com", "castdock.example.net"},
	}})
	server.networkEvents.record(networkEvent{OccurredAt: latestScan, Client: "ios", Description: "Home synchronized", Method: http.MethodGet, Path: "/api/home", Status: http.StatusOK})
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system", nil))

	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var payload map[string]json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode system: %v", err)
	}
	for _, field := range []string{"runtime", "statistics", "server", "networkEvents", "configuration"} {
		if _, ok := payload[field]; !ok {
			t.Errorf("missing field %q: %s", field, response.Body.String())
		}
	}
	if len(payload) != 5 {
		t.Fatalf("top-level fields=%v", payload)
	}
	body := response.Body.String()
	for _, expected := range []string{`"feedCount":12`, `"databaseBytes":2097152`, `"listenAddress":"0.0.0.0:8080"`, `"maxOPMLFeeds":500`, `"authenticationEnabled":true`, `"discoveryProvider":"Podcast Index"`, `"hostCheckEnabled":true`, `"allowedHosts":["podcasts.example.com","castdock.example.net"]`, `"description":"Home synchronized"`} {
		if !strings.Contains(body, expected) {
			t.Errorf("system response missing %s: %s", expected, body)
		}
	}
	for _, forbidden := range []string{"PATH", "HOME", "PASSWORD", "SECRET", "unknownConfiguration"} {
		if strings.Contains(body, forbidden) {
			t.Errorf("system response exposed %q: %s", forbidden, body)
		}
	}
}

func TestAPISystemReportsDiscoveryOff(t *testing.T) {
	server := newSystemAPITestServer(t, &fakeRepository{}, Options{})
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system", nil))
	if !strings.Contains(response.Body.String(), `"discoveryProvider":"Off"`) {
		t.Fatalf("system response = %s", response.Body.String())
	}
}

func TestAPISystemListsNoAllowedHostsAsAnEmptyArray(t *testing.T) {
	server := newSystemAPITestServer(t, &fakeRepository{}, Options{})
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system", nil))
	for _, expected := range []string{`"hostCheckEnabled":false`, `"allowedHosts":[]`} {
		if !strings.Contains(response.Body.String(), expected) {
			t.Errorf("system response missing %s: %s", expected, response.Body.String())
		}
	}
}

func TestAPISystemRoutesRequireAuthentication(t *testing.T) {
	authentication := authn.New("listener", "password", time.Hour)
	server := newSystemAPITestServer(t, &fakeRepository{}, Options{Authentication: authentication})
	for _, path := range []string{"/api/history", "/api/system", "/api/system/network-events/stream", "/api/system/traffic"} {
		t.Run(path, func(t *testing.T) {
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test"+path, nil))
			assertAPIError(t, response, http.StatusUnauthorized, "authentication_required")
			if got := response.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store", got)
			}
		})
	}
}

func TestStructuredAPIsReturnJSONWhenSessionValidationFails(t *testing.T) {
	authentication, err := authn.NewPersistent(
		"listener", "password", "0123456789abcdef0123456789abcdef", time.Hour,
		failingValidationSessionStore{},
	)
	if err != nil {
		t.Fatalf("NewPersistent() error=%v", err)
	}
	server := newSystemAPITestServer(t, &fakeRepository{}, Options{Authentication: authentication})
	for _, path := range []string{
		"/api/history",
		"/api/system",
		"/api/system/network-events/stream",
		"/api/feeds",
	} {
		t.Run(path, func(t *testing.T) {
			request := httptest.NewRequest(http.MethodGet, "http://castdock.test"+path, nil)
			request.AddCookie(&http.Cookie{Name: sessionCookieName, Value: "opaque-session-token"})
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, request)

			assertAPIError(t, response, http.StatusInternalServerError, "internal_error")
			if got := response.Header().Get("Content-Type"); got != "application/json" {
				t.Fatalf("Content-Type=%q body=%s", got, response.Body.String())
			}
			if strings.Contains(response.Body.String(), "session store unavailable") {
				t.Fatalf("internal session error exposed: %s", response.Body.String())
			}
		})
	}
}

func TestAPINetworkEventStreamSendsSnapshotsAndStopsOnCancellation(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	server.networkEvents.record(networkEvent{OccurredAt: time.Date(2026, 11, 20, 19, 0, 0, 0, time.UTC), Client: "ios", Description: "Older", Method: http.MethodGet, Path: "/api/home", Status: http.StatusOK})
	ctx, cancel := context.WithCancel(context.Background())
	request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system/network-events/stream", nil).WithContext(ctx)
	response := newSynchronizedStreamRecorder()
	done := make(chan struct{})
	go func() {
		server.Handler().ServeHTTP(response, request)
		close(done)
	}()
	waitForStreamFlush(t, response)

	server.networkEvents.record(networkEvent{OccurredAt: time.Date(2026, 11, 20, 20, 0, 0, 0, time.UTC), Client: "web", Description: "Newer", Method: http.MethodGet, Path: "/api/history", Status: http.StatusOK})
	waitForStreamFlush(t, response)
	cancel()
	waitForStreamDone(t, done)

	body := response.BodyString()
	if response.Header().Get("Content-Type") != "text/event-stream" || strings.Count(body, "event: network-events") != 2 {
		t.Fatalf("headers=%v body=%s", response.Header(), body)
	}
	latest := body[strings.LastIndex(body, "event: network-events"):]
	if strings.Index(latest, `"description":"Newer"`) > strings.Index(latest, `"description":"Older"`) {
		t.Fatalf("later snapshot is not newest first: %s", latest)
	}
}

func TestAPINetworkEventStreamEndsOnGracefulShutdown(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	listener := httptest.NewUnstartedServer(server.Handler())
	listener.Config.RegisterOnShutdown(server.CloseStreams)
	listener.Start()
	t.Cleanup(listener.Close)

	response, err := listener.Client().Get(listener.URL + "/api/system/network-events/stream")
	if err != nil {
		t.Fatalf("open stream: %v", err)
	}
	defer response.Body.Close()
	firstEvent := make([]byte, len("event: network-events"))
	if _, err := io.ReadFull(response.Body, firstEvent); err != nil || string(firstEvent) != "event: network-events" {
		t.Fatalf("first event=%q err=%v", firstEvent, err)
	}
	bodyClosed := make(chan error, 1)
	go func() {
		_, err := io.Copy(io.Discard, response.Body)
		bodyClosed <- err
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	started := time.Now()
	if err := listener.Config.Shutdown(ctx); err != nil {
		t.Fatalf("Shutdown() error=%v after %s", err, time.Since(started))
	}
	select {
	case err := <-bodyClosed:
		if err != nil {
			t.Fatalf("stream did not end cleanly: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("stream still open after shutdown")
	}

	// A stream that arrives after shutdown began sends its snapshot and ends.
	late := newSynchronizedStreamRecorder()
	done := make(chan struct{})
	go func() {
		server.Handler().ServeHTTP(late, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system/network-events/stream", nil))
		close(done)
	}()
	waitForStreamDone(t, done)
	server.CloseStreams()
}

func TestAPINetworkEventStreamKeepsAuthenticationDisabledConnectionOpen(t *testing.T) {
	previous := networkEventKeepaliveInterval
	networkEventKeepaliveInterval = 5 * time.Millisecond
	t.Cleanup(func() { networkEventKeepaliveInterval = previous })
	server := newTestServer(t, &fakeRepository{})
	ctx, cancel := context.WithCancel(context.Background())
	response := newSynchronizedStreamRecorder()
	done := make(chan struct{})
	go func() {
		server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system/network-events/stream", nil).WithContext(ctx))
		close(done)
	}()
	waitForStreamFlush(t, response)
	waitForStreamFlush(t, response)
	select {
	case <-done:
		t.Fatal("authentication-disabled stream closed after keepalive")
	default:
	}
	if !strings.Contains(response.BodyString(), ": keepalive\n\n") {
		t.Fatalf("keepalive missing: %s", response.BodyString())
	}
	cancel()
	waitForStreamDone(t, done)
}

func TestAPINetworkEventStreamClosesWhenSessionRevoked(t *testing.T) {
	previous := networkEventKeepaliveInterval
	networkEventKeepaliveInterval = 5 * time.Millisecond
	t.Cleanup(func() { networkEventKeepaliveInterval = previous })
	authentication := authn.New("listener", "password", time.Hour)
	server := newSystemAPITestServer(t, &fakeRepository{}, Options{Authentication: authentication})
	request, token := authenticatedAPIRequest(t, authentication, "http://castdock.test/api/system/network-events/stream")
	response := newSynchronizedStreamRecorder()
	done := make(chan struct{})
	go func() {
		server.Handler().ServeHTTP(response, request)
		close(done)
	}()
	waitForStreamFlush(t, response)
	if err := authentication.Revoke(context.Background(), token); err != nil {
		t.Fatalf("Revoke() error=%v", err)
	}
	server.networkEvents.record(networkEvent{Description: "Must not be emitted"})
	waitForStreamDone(t, done)
	bodyBefore := response.BodyString()
	server.networkEvents.record(networkEvent{Description: "Also must not be emitted"})
	if bodyAfter := response.BodyString(); bodyAfter != bodyBefore || strings.Contains(bodyAfter, "Must not be emitted") {
		t.Fatalf("revoked stream emitted later snapshot: %s", bodyAfter)
	}
}

func TestAPINetworkEventStreamClosesWhenSessionExpires(t *testing.T) {
	previous := networkEventKeepaliveInterval
	networkEventKeepaliveInterval = 5 * time.Millisecond
	t.Cleanup(func() { networkEventKeepaliveInterval = previous })
	authentication := authn.New("listener", "password", 20*time.Millisecond)
	server := newSystemAPITestServer(t, &fakeRepository{}, Options{Authentication: authentication})
	request, _ := authenticatedAPIRequest(t, authentication, "http://castdock.test/api/system/network-events/stream")
	response := newSynchronizedStreamRecorder()
	done := make(chan struct{})
	go func() {
		server.Handler().ServeHTTP(response, request)
		close(done)
	}()
	waitForStreamFlush(t, response)
	waitForStreamDone(t, done)
}

func TestNetworkEventsDescribeSystemAPIsWithoutSensitiveRequestData(t *testing.T) {
	repository := &fakeRepository{history: []podcast.Episode{{ID: 1, FeedPlaybackSpeed: 1}}}
	server := newTestServer(t, repository)
	request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/history?token=query-secret", strings.NewReader("body-secret"))
	request.AddCookie(&http.Cookie{Name: "private", Value: "cookie-secret"})
	request.Header.Set("Authorization", "Bearer header-secret")
	server.Handler().ServeHTTP(httptest.NewRecorder(), request)
	server.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system", nil))

	encoded, err := json.Marshal(server.networkEvents.recent())
	if err != nil {
		t.Fatalf("marshal events: %v", err)
	}
	text := string(encoded)
	for _, expected := range []string{`"description":"Play History synchronized"`, `"path":"/api/history"`, `"description":"System synchronized"`, `"path":"/api/system"`} {
		if !strings.Contains(text, expected) {
			t.Errorf("events missing %s: %s", expected, text)
		}
	}
	for _, secret := range []string{"query-secret", "cookie-secret", "header-secret", "body-secret", "token="} {
		if strings.Contains(text, secret) {
			t.Errorf("events exposed %q: %s", secret, text)
		}
	}
}

func TestNetworkEventFieldsAreBoundedAndSingleLine(t *testing.T) {
	store := &networkEventStore{}
	store.record(networkEvent{
		Client: strings.Repeat("c", 80) + "\nsecret", Description: strings.Repeat("d", 150),
		Method: strings.Repeat("M", 20), Path: "/api/" + strings.Repeat("p", 300),
	})
	event := store.recent()[0]
	if len(event.Client) > 64 || len(event.Description) > 128 || len(event.Method) > 16 || len(event.Path) > 256 {
		t.Fatalf("unbounded event=%#v", event)
	}
	if strings.ContainsAny(event.Client+event.Description+event.Method+event.Path, "\r\n") {
		t.Fatalf("event contains line break=%#v", event)
	}
}

func TestOpenAPIHistoryAndSystemContracts(t *testing.T) {
	contents, err := apidocs.Files.ReadFile("openapi.yaml")
	if err != nil {
		t.Fatalf("read OpenAPI document: %v", err)
	}
	type reference struct {
		Ref string `yaml:"$ref"`
	}
	var document struct {
		Paths map[string]map[string]struct {
			Responses map[string]struct {
				Ref     string `yaml:"$ref"`
				Content map[string]struct {
					Schema reference `yaml:"schema"`
				} `yaml:"content"`
			} `yaml:"responses"`
		} `yaml:"paths"`
		Components struct {
			Schemas map[string]struct {
				AdditionalProperties *bool `yaml:"additionalProperties"`
			} `yaml:"schemas"`
		} `yaml:"components"`
	}
	if err := yaml.Unmarshal(contents, &document); err != nil {
		t.Fatalf("parse OpenAPI document: %v", err)
	}
	for path, schema := range map[string]string{
		"/api/history": "#/components/schemas/History",
		"/api/system":  "#/components/schemas/System",
	} {
		operation := document.Paths[path]["get"]
		if got := operation.Responses["200"].Content["application/json"].Schema.Ref; got != schema {
			t.Errorf("GET %s response schema=%q want=%q", path, got, schema)
		}
		if got := operation.Responses["401"].Ref; got != "#/components/responses/UnauthorizedAPIError" {
			t.Errorf("GET %s 401=%q", path, got)
		}
	}
	stream := document.Paths["/api/system/network-events/stream"]["get"]
	if _, ok := stream.Responses["200"].Content["text/event-stream"]; !ok {
		t.Error("SSE response content type is not documented")
	}
	if got := stream.Responses["401"].Ref; got != "#/components/responses/UnauthorizedAPIError" {
		t.Errorf("SSE 401=%q", got)
	}
	if got := stream.Responses["500"].Content["application/json"].Schema.Ref; got != "#/components/schemas/APIError" {
		t.Errorf("SSE JSON 500 schema=%q", got)
	}
	if _, ok := stream.Responses["500"].Content["text/plain"]; !ok {
		t.Error("SSE streaming-unsupported text 500 is not documented")
	}
	for _, schema := range []string{"History", "System", "SystemRuntime", "SystemStatistics", "SystemConfiguration", "NetworkEvent", "NetworkEventSnapshot"} {
		if _, ok := document.Components.Schemas[schema]; !ok {
			t.Errorf("missing schema %s", schema)
		}
	}
}

func waitForStreamFlush(t *testing.T, response *synchronizedStreamRecorder) {
	t.Helper()
	select {
	case <-response.flushes:
	case <-time.After(time.Second):
		t.Fatalf("timed out waiting for stream flush; body=%s", response.BodyString())
	}
}

func waitForStreamDone(t *testing.T, done <-chan struct{}) {
	t.Helper()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("timed out waiting for stream to close")
	}
}

func newSystemAPITestServer(t *testing.T, repository Repository, options Options) *Server {
	t.Helper()
	if options.MaxOPMLBytes == 0 {
		options.MaxOPMLBytes = 1024
	}
	if options.MaxOPMLFeeds == 0 {
		options.MaxOPMLFeeds = 10
	}
	server, err := New(repository, nil, slog.New(slog.NewTextHandler(io.Discard, nil)), options)
	if err != nil {
		t.Fatalf("New() error=%v", err)
	}
	return server
}

func authenticatedAPIRequest(t *testing.T, authentication *authn.Manager, target string) (*http.Request, string) {
	t.Helper()
	token, err := authentication.CreateSession(context.Background())
	if err != nil {
		t.Fatalf("CreateSession() error=%v", err)
	}
	request := httptest.NewRequest(http.MethodGet, target, nil)
	request.AddCookie(&http.Cookie{Name: sessionCookieName, Value: token})
	return request, token
}

func TestAPISystemTrafficReportsClientRequestsByCategory(t *testing.T) {
	server := newSystemAPITestServer(t, &fakeRepository{}, Options{})
	for range 2 {
		request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/home", nil)
		request.Header.Set("X-CastDock-Client", "ios")
		server.Handler().ServeHTTP(httptest.NewRecorder(), request)
	}
	server.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "http://castdock.test/index.html", nil))

	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system/traffic?range=7d", nil))
	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var payload apiTrafficResponse
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode traffic: %v", err)
	}
	if payload.Range != "7d" || payload.BucketSeconds != 6*3600 || len(payload.Series) != 28 {
		t.Fatalf("range=%q bucket=%d series=%d", payload.Range, payload.BucketSeconds, len(payload.Series))
	}
	if payload.Client.Requests != 2 || payload.Client.BytesOut <= 0 || len(payload.Categories) != 1 {
		t.Fatalf("payload = %+v", payload)
	}
	category := payload.Categories[0]
	if category.Direction != "client" || category.Category != "Home synchronized" || category.Requests != 2 {
		t.Fatalf("category = %+v", category)
	}
	if len(payload.Clients) != 1 || payload.Clients[0].Client != "ios" {
		t.Fatalf("clients = %+v", payload.Clients)
	}
	if strings.Contains(response.Body.String(), "/api/home") {
		t.Fatalf("traffic response exposed a path: %s", response.Body.String())
	}
}

func TestAPISystemTrafficRejectsUnknownRange(t *testing.T) {
	server := newSystemAPITestServer(t, &fakeRepository{}, Options{})
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system/traffic?range=1y", nil))
	assertAPIError(t, response, http.StatusBadRequest, "invalid_query")
}

func TestAPISystemReportsServerInternals(t *testing.T) {
	server := newSystemAPITestServer(t, &fakeRepository{}, Options{})
	server.Handler().ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "http://castdock.test/api/feeds/abc", nil))
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system", nil))
	var payload struct {
		Server apiServerInternals `json:"server"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode system: %v", err)
	}
	if payload.Server.Goroutines <= 0 || payload.Server.RequestsServed != 1 || payload.Server.ClientErrors != 1 || payload.Server.CPUs <= 0 {
		t.Fatalf("server internals = %+v", payload.Server)
	}
}

func TestAPINetworkEventStreamOutlivesTheServerWriteTimeout(t *testing.T) {
	previous := networkEventKeepaliveInterval
	networkEventKeepaliveInterval = 20 * time.Millisecond
	t.Cleanup(func() { networkEventKeepaliveInterval = previous })
	server := newTestServer(t, &fakeRepository{})
	// A real listener with the kind of write timeout production sets:
	// a recorder has no connection deadline to hit.
	httpServer := httptest.NewUnstartedServer(server.Handler())
	httpServer.Config.WriteTimeout = 150 * time.Millisecond
	httpServer.Start()
	t.Cleanup(httpServer.Close)
	t.Cleanup(server.CloseStreams)

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, httpServer.URL+"/api/system/network-events/stream", nil)
	if err != nil {
		t.Fatalf("NewRequest() error = %v", err)
	}
	response, err := httpServer.Client().Do(request)
	if err != nil {
		t.Fatalf("open stream: %v", err)
	}
	t.Cleanup(func() { response.Body.Close() })
	snapshots := make(chan struct{}, 16)
	go func() {
		defer close(snapshots)
		scanner := bufio.NewScanner(response.Body)
		scanner.Buffer(make([]byte, 0, 64<<10), 1<<20)
		for scanner.Scan() {
			if strings.HasPrefix(scanner.Text(), "event: network-events") {
				snapshots <- struct{}{}
			}
		}
	}()
	waitForSnapshot := func(what string) {
		t.Helper()
		select {
		case _, open := <-snapshots:
			if !open {
				t.Fatalf("stream ended before %s", what)
			}
		case <-time.After(3 * time.Second):
			t.Fatalf("timed out waiting for %s", what)
		}
	}
	waitForSnapshot("the first snapshot")

	time.Sleep(3 * httpServer.Config.WriteTimeout)
	server.networkEvents.record(networkEvent{OccurredAt: time.Now(), Client: "web", Description: "Later", Method: http.MethodGet, Path: "/api/home", Status: http.StatusOK})
	waitForSnapshot("a snapshot after the server write timeout had passed")
}

func TestAPISystemTrafficGroupsUnrecognizedClientNames(t *testing.T) {
	server := newSystemAPITestServer(t, &fakeRepository{}, Options{})
	for _, name := range []string{"scanner-1", "scanner-2", "IOS"} {
		request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/home", nil)
		request.Header.Set("X-CastDock-Client", name)
		server.Handler().ServeHTTP(httptest.NewRecorder(), request)
	}

	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test/api/system/traffic?range=7d", nil))
	var payload apiTrafficResponse
	if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode traffic: %v", err)
	}
	requests := map[string]int64{}
	for _, client := range payload.Clients {
		requests[client.Client] = int64(client.Requests)
	}
	if len(requests) != 2 || requests["other"] != 2 || requests["ios"] != 1 {
		t.Fatalf("clients = %+v", payload.Clients)
	}
	if strings.Contains(response.Body.String(), "scanner") {
		t.Fatalf("a caller-chosen client name became a traffic label: %s", response.Body.String())
	}
}
