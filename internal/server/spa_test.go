package server

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"

	webassets "github.com/rlommers/castdock/web"
)

func TestSPAHandlerServesShellRoutesAndAssetsWithCachePolicy(t *testing.T) {
	handler, err := newSPAHandler(webassets.Files)
	if err != nil {
		t.Fatalf("newSPAHandler() error = %v", err)
	}

	for _, path := range []string{"/", "/index.html", "/listen", "/library/subscriptions/7", "/history", "/new-client-route"} {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test"+path, nil))
		if response.Code != http.StatusOK || !strings.Contains(response.Body.String(), `<div id="root"></div>`) {
			t.Errorf("GET %s: status=%d body=%s", path, response.Code, response.Body.String())
		}
		if got := response.Header().Get("Cache-Control"); got != "no-cache" {
			t.Errorf("GET %s Cache-Control = %q, want no-cache", path, got)
		}
	}

	assets, err := fs.Glob(webassets.Files, "dist/assets/*")
	if err != nil || len(assets) == 0 {
		t.Fatalf("find embedded assets: paths=%v error=%v", assets, err)
	}
	assetPath := "/" + strings.TrimPrefix(assets[0], "dist/")
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test"+assetPath, nil))
	if response.Code != http.StatusOK || response.Body.Len() == 0 {
		t.Fatalf("GET %s: status=%d body=%s", assetPath, response.Code, response.Body.String())
	}
	if got := response.Header().Get("Cache-Control"); got != "public, max-age=31536000, immutable" {
		t.Fatalf("asset Cache-Control = %q", got)
	}
}

func TestSPAHandlerDoesNotFallbackForAssetsOrReservedServicePaths(t *testing.T) {
	handler, err := newSPAHandler(webassets.Files)
	if err != nil {
		t.Fatalf("newSPAHandler() error = %v", err)
	}

	for _, path := range []string{
		"/assets",
		"/assets/missing-deadbeef.js",
		"/missing.css",
		"/api/not-a-route",
		"/swagger/not-a-route",
		"/healthz/not-a-route",
	} {
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "http://castdock.test"+path, nil))
		if response.Code != http.StatusNotFound || strings.Contains(response.Body.String(), `<div id="root"></div>`) {
			t.Errorf("GET %s: status=%d body=%s", path, response.Code, response.Body.String())
		}
	}
}

func TestNewSPAHandlerRejectsMissingBundle(t *testing.T) {
	_, err := newSPAHandler(fstest.MapFS{"dist/assets/app-deadbeef.js": {Data: []byte("app")}})
	if err == nil || !strings.Contains(err.Error(), "dist/index.html") {
		t.Fatalf("newSPAHandler() error = %v, want missing index error", err)
	}
}

func TestRemovedPresentationWritesAreNotRouted(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	for _, path := range []string{
		"/login", "/logout", "/feeds", "/feeds/1/refresh", "/refresh", "/import",
		"/library/import", "/episodes/1/archive", "/episodes/1/queue", "/episodes/1/played",
		"/queue/reorder",
	} {
		request := httptest.NewRequest(http.MethodPost, "http://castdock.test"+path, nil)
		request.Header.Set("Origin", "http://castdock.test")
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, request)
		if response.Code != http.StatusMethodNotAllowed {
			t.Errorf("POST %s status=%d, want %d", path, response.Code, http.StatusMethodNotAllowed)
		}
	}
}
