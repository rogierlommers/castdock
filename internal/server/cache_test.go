package server

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestAPIResponsesPreventCaching(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	for _, path := range []string{
		"/api/session", "/api/home", "/api/feeds", "/api/feeds/1",
		"/api/episodes/1", "/api/episodes/recent", "/api/episodes/archive", "/api/episodes/search?q=x",
		"/api/history", "/api/system", "/api/library/export.opml",
		"/api/openapi.yaml", "/api/episodes/invalid", "/api/unknown",
		"/api/system/network-events/stream",
	} {
		t.Run(path, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			cancel() // Let the event stream return after its initial snapshot.
			request := httptest.NewRequest(http.MethodGet, "http://castdock.test"+path, nil).WithContext(ctx)
			response := httptest.NewRecorder()
			server.Handler().ServeHTTP(response, request)
			if got := response.Header().Get("Cache-Control"); got != "no-store" {
				t.Fatalf("Cache-Control = %q, want no-store (status %d)", got, response.Code)
			}
		})
	}
}

func TestRejectedAPIWritesPreventCaching(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/queue/reorder", nil)
	request.Header.Set("Sec-Fetch-Site", "cross-site")
	response := httptest.NewRecorder()
	server.Handler().ServeHTTP(response, request)
	if response.Code != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", response.Code)
	}
	if got := response.Header().Get("Cache-Control"); got != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", got)
	}
}
