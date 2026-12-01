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
	"github.com/rlommers/castdock/internal/podcast"
)

func TestAPISessionStatusWhenAuthenticationDisabled(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/session", nil)
	response := httptest.NewRecorder()

	server.Handler().ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	if len(response.Result().Cookies()) != 0 {
		t.Fatalf("session status created cookies: %#v", response.Result().Cookies())
	}
	assertSessionStatus(t, response.Body.Bytes(), false, true)
}

func TestAPISessionStatusWhenAuthenticationEnabled(t *testing.T) {
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	authentication := authn.New("listener", "correct horse battery staple", time.Hour)
	server, err := New(&fakeRepository{}, nil, logger, Options{
		MaxOPMLBytes: 1024, MaxOPMLFeeds: 10, Authentication: authentication,
	})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}

	t.Run("missing cookie", func(t *testing.T) {
		request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/session", nil)
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, request)
		if response.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
		}
		assertSessionStatus(t, response.Body.Bytes(), true, false)
	})

	t.Run("invalid cookie", func(t *testing.T) {
		request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/session", nil)
		request.AddCookie(&http.Cookie{Name: sessionCookieName, Value: "not-a-session"})
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, request)
		if response.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
		}
		assertSessionStatus(t, response.Body.Bytes(), true, false)
	})

	t.Run("valid cookie", func(t *testing.T) {
		token, createErr := authentication.CreateSession(context.Background())
		if createErr != nil {
			t.Fatalf("CreateSession() error = %v", createErr)
		}
		request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/session", nil)
		request.AddCookie(&http.Cookie{Name: sessionCookieName, Value: token})
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, request)
		if response.Code != http.StatusOK {
			t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
		}
		assertSessionStatus(t, response.Body.Bytes(), true, true)
		for _, secret := range []string{"listener", "correct horse battery staple", token, sessionCookieName} {
			if strings.Contains(response.Body.String(), secret) {
				t.Fatalf("session status exposed %q: %s", secret, response.Body.String())
			}
		}
	})
}

func assertSessionStatus(t *testing.T, body []byte, authenticationEnabled, authenticated bool) {
	t.Helper()
	var response map[string]any
	if err := json.Unmarshal(body, &response); err != nil {
		t.Fatalf("decode session status: %v", err)
	}
	want := map[string]any{
		"authenticationEnabled": authenticationEnabled,
		"authenticated":         authenticated,
	}
	if len(response) != len(want) {
		t.Fatalf("session status fields = %#v, want only %#v", response, want)
	}
	for key, value := range want {
		if response[key] != value {
			t.Fatalf("session status %s = %#v, want %#v", key, response[key], value)
		}
	}
}

func TestAPIHomeIncludesSanitizedCurrentPlayingEpisode(t *testing.T) {
	repository := &fakeRepository{nowPlaying: podcast.Episode{
		ID: 44, FeedID: 7, FeedTitle: "Current podcast", Title: "Current episode",
		DescriptionHTML: `<p>Allowed <a href="https://example.com">link</a></p><script>bad()</script>`,
		EnclosureURL:    "https://example.com/current.mp3", FeedPlaybackSpeed: 1.25,
	}}
	server := newTestServer(t, repository)
	request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/home", nil)
	response := httptest.NewRecorder()

	server.Handler().ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var home struct {
		Inbox          []json.RawMessage   `json:"inbox"`
		UpNext         []json.RawMessage   `json:"upNext"`
		CurrentPlaying *apiEpisodeResponse `json:"currentPlaying"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &home); err != nil {
		t.Fatalf("decode home response: %v", err)
	}
	if home.Inbox == nil || home.UpNext == nil {
		t.Fatalf("existing iOS arrays changed: %#v", home)
	}
	if home.CurrentPlaying == nil || home.CurrentPlaying.ID != 44 {
		t.Fatalf("currentPlaying = %#v", home.CurrentPlaying)
	}
	if got := home.CurrentPlaying.DescriptionHTML; !strings.Contains(got, `href="https://example.com"`) || strings.Contains(got, "<script") || strings.Contains(got, "bad()") {
		t.Fatalf("currentPlaying descriptionHtml was not sanitized: %q", got)
	}
}

func TestAPIHomeOmitsCurrentPlayingWhenNoneExists(t *testing.T) {
	server := newTestServer(t, &fakeRepository{})
	request := httptest.NewRequest(http.MethodGet, "http://castdock.test/api/home", nil)
	response := httptest.NewRecorder()

	server.Handler().ServeHTTP(response, request)

	if response.Code != http.StatusOK {
		t.Fatalf("status=%d body=%s", response.Code, response.Body.String())
	}
	var home map[string]json.RawMessage
	if err := json.Unmarshal(response.Body.Bytes(), &home); err != nil {
		t.Fatalf("decode home response: %v", err)
	}
	if _, exists := home["currentPlaying"]; exists {
		t.Fatalf("empty currentPlaying should be omitted: %s", response.Body.String())
	}
	if _, exists := home["inbox"]; !exists {
		t.Fatalf("iOS inbox field missing: %s", response.Body.String())
	}
	if _, exists := home["upNext"]; !exists {
		t.Fatalf("iOS upNext field missing: %s", response.Body.String())
	}
}
