package server

import (
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	authn "github.com/rlommers/castdock/internal/auth"
)

func TestLoginLimiterAllowsABurstThenOneAttemptPerInterval(t *testing.T) {
	now := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)
	limiter := newLoginLimiter()
	limiter.now = func() time.Time { return now }
	for attempt := range loginFailureBurst {
		if wait := limiter.admit("192.0.2.1"); wait != 0 {
			t.Fatalf("attempt %d refused for %v", attempt+1, wait)
		}
	}
	if wait := limiter.admit("192.0.2.1"); wait != loginFailureInterval {
		t.Fatalf("wait after the burst = %v, want %v", wait, loginFailureInterval)
	}
	if wait := limiter.admit("192.0.2.2"); wait != 0 {
		t.Fatalf("another address refused for %v", wait)
	}

	now = now.Add(loginFailureInterval)
	if wait := limiter.admit("192.0.2.1"); wait != 0 {
		t.Fatalf("attempt after one interval refused for %v", wait)
	}
	if wait := limiter.admit("192.0.2.1"); wait == 0 {
		t.Fatal("a second attempt in the same interval was admitted")
	}

	limiter.succeeded("192.0.2.1")
	if wait := limiter.admit("192.0.2.1"); wait != 0 {
		t.Fatalf("attempt after a successful login refused for %v", wait)
	}
}

func TestLoginLimiterSharesOneAllowanceOnceItsTableIsFull(t *testing.T) {
	now := time.Date(2026, 12, 20, 9, 0, 0, 0, time.UTC)
	limiter := newLoginLimiter()
	limiter.now = func() time.Time { return now }
	for address := range loginLimiterMaxAddresses {
		limiter.admit(fmt.Sprintf("tracked-%d", address))
	}
	for address := range loginFailureBurst {
		if wait := limiter.admit(fmt.Sprintf("overflow-%d", address)); wait != 0 {
			t.Fatalf("overflow attempt %d refused for %v", address+1, wait)
		}
	}
	if wait := limiter.admit("overflow-further"); wait == 0 {
		t.Fatal("addresses beyond the table were not limited together")
	}
	if len(limiter.attempts) > loginLimiterMaxAddresses+1 {
		t.Fatalf("table grew to %d entries", len(limiter.attempts))
	}

	// Entries whose attempts have drained make room again.
	now = now.Add(time.Hour)
	if wait := limiter.admit("later"); wait != 0 {
		t.Fatalf("attempt after the table drained refused for %v", wait)
	}
	if len(limiter.attempts) != 1 {
		t.Fatalf("drained entries were kept: %d", len(limiter.attempts))
	}
}

func TestAPISessionRefusesLoginsFromAnAddressThatSpentItsAttempts(t *testing.T) {
	authentication := authn.New("listener", "password", time.Hour)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	server, err := New(&fakeRepository{}, nil, logger, Options{MaxOPMLBytes: 1024, MaxOPMLFeeds: 10, Authentication: authentication})
	if err != nil {
		t.Fatalf("New() error = %v", err)
	}
	login := func(remoteAddress string) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, "http://castdock.test/api/session", strings.NewReader(`{"username":"listener","password":"password"}`))
		request.Header.Set("Content-Type", "application/json")
		request.Header.Set("X-CastDock-Client", "ios")
		request.RemoteAddr = remoteAddress
		response := httptest.NewRecorder()
		server.Handler().ServeHTTP(response, request)
		return response
	}
	for range loginFailureBurst {
		server.logins.admit("192.0.2.1")
	}

	refused := login("192.0.2.1:40000")
	if refused.Code != http.StatusTooManyRequests || refused.Header().Get("Retry-After") == "" || len(refused.Result().Cookies()) != 0 {
		t.Fatalf("status=%d headers=%v", refused.Code, refused.Header())
	}
	if other := login("198.51.100.7:40000"); other.Code != http.StatusNoContent {
		t.Fatalf("another address: status=%d body=%s", other.Code, other.Body.String())
	}
}
