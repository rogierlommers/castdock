package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestHostPolicyAcceptsAddressesLocalNamesAndListedHosts(t *testing.T) {
	policy := newHostPolicy(true, []string{"podcasts.example.com", "NAS.lan."})
	cases := map[string]bool{
		"":                          true,
		"192.168.1.20":              true,
		"192.168.1.20:8080":         true,
		"127.0.0.1:8080":            true,
		"[::1]:8080":                true,
		"[fd00::20]":                true,
		"localhost:8080":            true,
		"castdock":                  true,
		"castdock:8080":             true,
		"Castdock.Local:8080":       true,
		"nas.home.arpa":             true,
		"podcasts.internal":         true,
		"app.localhost:5173":        true,
		"podcasts.example.com":      true,
		"Podcasts.Example.com.:443": true,
		"nas.lan:8080":              true,
		"attacker.example":          false,
		"attacker.example:8080":     false,
		"sub.podcasts.example.com":  false,
		"example.com":               false,
		"notlocal":                  true,
		"evil.example:80:.local":    false,
		"evil.example/.local":       false,
		"local":                     true,
		"attackerlocal.example":     false,
		"192.168.1.20.attacker.dev": false,
	}
	for host, want := range cases {
		if got := policy.allows(host); got != want {
			t.Errorf("allows(%q) = %t, want %t", host, got, want)
		}
	}

	if !newHostPolicy(false, nil).allows("attacker.example") {
		t.Error("a disabled policy must accept every host")
	}
}

func TestRequestsForAHostThatIsNotAllowedAreRefused(t *testing.T) {
	repository := &fakeRepository{}
	server := newSystemAPITestServer(t, repository, Options{CheckHost: true, AllowedHosts: []string{"podcasts.example.com"}})

	// A rebinding page is same-origin to the browser, so fetch metadata and
	// Origin all look right; only the Host header names the attacker.
	rebound := httptest.NewRecorder()
	request := httptest.NewRequest(http.MethodGet, "http://attacker.example:8080/api/system", nil)
	request.Header.Set("Sec-Fetch-Site", "same-origin")
	server.Handler().ServeHTTP(rebound, request)
	assertAPIError(t, rebound, http.StatusMisdirectedRequest, "host_not_allowed")

	write := httptest.NewRecorder()
	request = httptest.NewRequest(http.MethodPost, "http://attacker.example:8080/api/feeds", strings.NewReader(`{"url":"https://example.com/feed.xml"}`))
	request.Header.Set("Sec-Fetch-Site", "same-origin")
	request.Header.Set("Origin", "http://attacker.example:8080")
	server.Handler().ServeHTTP(write, request)
	assertAPIError(t, write, http.StatusMisdirectedRequest, "host_not_allowed")

	shell := httptest.NewRecorder()
	server.Handler().ServeHTTP(shell, httptest.NewRequest(http.MethodGet, "http://attacker.example:8080/", nil))
	if shell.Code != http.StatusMisdirectedRequest || !strings.Contains(shell.Body.String(), "CASTDOCK_ALLOWED_HOSTS") {
		t.Fatalf("shell status=%d body=%q, want 421 naming the setting", shell.Code, shell.Body.String())
	}

	for _, target := range []string{"http://192.168.1.20:8080/api/system", "http://podcasts.example.com/api/system", "http://castdock.local:8080/api/system"} {
		recorder := httptest.NewRecorder()
		server.Handler().ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, target, nil))
		if recorder.Code != http.StatusOK {
			t.Fatalf("GET %s status=%d body=%s, want 200", target, recorder.Code, recorder.Body.String())
		}
	}
}
