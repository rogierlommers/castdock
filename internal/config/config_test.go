package config

import (
	"testing"
	"time"
)

func TestLoadDefaults(t *testing.T) {
	for _, name := range []string{
		"CASTDOCK_LISTEN_ADDR", "CASTDOCK_DATABASE_PATH", "CASTDOCK_REFRESH_INTERVAL",
		"CASTDOCK_HTTP_TIMEOUT", "CASTDOCK_MAX_FEED_BYTES", "CASTDOCK_MAX_OPML_BYTES",
		"CASTDOCK_MAX_OPML_FEEDS", "CASTDOCK_REFRESH_CONCURRENCY", "CASTDOCK_ALLOW_PRIVATE_FEEDS", "CASTDOCK_ACCESS_LOG_ENABLED", "CASTDOCK_LOG_LEVEL",
		"CASTDOCK_AUTH_USERNAME", "CASTDOCK_AUTH_PASSWORD", "CASTDOCK_SESSION_SECRET", "CASTDOCK_SESSION_TTL",
	} {
		t.Setenv(name, "")
	}
	// An explicitly empty value is invalid for required strings, so restore those
	// defaults by testing only variables whose absence has different semantics.
	t.Setenv("CASTDOCK_LISTEN_ADDR", defaultListenAddr)
	t.Setenv("CASTDOCK_DATABASE_PATH", defaultDatabasePath)
	t.Setenv("CASTDOCK_REFRESH_INTERVAL", defaultRefresh.String())
	t.Setenv("CASTDOCK_HTTP_TIMEOUT", defaultHTTPTimeout.String())
	t.Setenv("CASTDOCK_MAX_FEED_BYTES", "10485760")
	t.Setenv("CASTDOCK_MAX_OPML_BYTES", "5242880")
	t.Setenv("CASTDOCK_MAX_OPML_FEEDS", "500")
	t.Setenv("CASTDOCK_REFRESH_CONCURRENCY", "4")
	t.Setenv("CASTDOCK_ALLOW_PRIVATE_FEEDS", "false")
	t.Setenv("CASTDOCK_ACCESS_LOG_ENABLED", "false")
	t.Setenv("CASTDOCK_AUTH_USERNAME", "")
	t.Setenv("CASTDOCK_AUTH_PASSWORD", "")
	t.Setenv("CASTDOCK_SESSION_SECRET", "")
	t.Setenv("CASTDOCK_SESSION_TTL", "720h")
	t.Setenv("CASTDOCK_LOG_LEVEL", "info")

	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() error = %v", err)
	}
	if cfg.RefreshInterval != time.Hour || cfg.HTTPTimeout != 20*time.Second {
		t.Fatalf("unexpected durations: %+v", cfg)
	}
	if cfg.AuthenticationEnabled() || cfg.SessionTTL != 30*24*time.Hour {
		t.Fatalf("unexpected authentication defaults: %+v", cfg)
	}
}

func TestLoadRequiresBothAuthenticationCredentials(t *testing.T) {
	t.Setenv("CASTDOCK_AUTH_USERNAME", "listener")
	t.Setenv("CASTDOCK_AUTH_PASSWORD", "")
	if _, err := Load(); err == nil {
		t.Fatal("Load() expected incomplete authentication error")
	}
}

func TestLoadRequiresStrongSessionSecretWhenAuthenticationIsEnabled(t *testing.T) {
	t.Setenv("CASTDOCK_AUTH_USERNAME", "listener")
	t.Setenv("CASTDOCK_AUTH_PASSWORD", "password")
	t.Setenv("CASTDOCK_SESSION_SECRET", "")
	if _, err := Load(); err == nil {
		t.Fatal("Load() expected missing session-secret validation error")
	}

	t.Setenv("CASTDOCK_SESSION_SECRET", "short")
	if _, err := Load(); err == nil {
		t.Fatal("Load() expected session-secret validation error")
	}

	t.Setenv("CASTDOCK_SESSION_SECRET", "0123456789abcdef0123456789abcdef")
	if _, err := Load(); err != nil {
		t.Fatalf("Load() with valid session secret error = %v", err)
	}
}

func TestLoadRejectsInvalidValues(t *testing.T) {
	t.Setenv("CASTDOCK_HTTP_TIMEOUT", "0")
	t.Setenv("CASTDOCK_MAX_FEED_BYTES", "-1")
	t.Setenv("CASTDOCK_LOG_LEVEL", "verbose")
	t.Setenv("CASTDOCK_ACCESS_LOG_ENABLED", "sometimes")
	if _, err := Load(); err == nil {
		t.Fatal("Load() expected validation error")
	}
}

func TestDefaultFeedLimitAllowsLargePodcastFeeds(t *testing.T) {
	if defaultMaxFeedBytes != 32<<20 {
		t.Fatalf("defaultMaxFeedBytes = %d, want %d", defaultMaxFeedBytes, 32<<20)
	}
}

func TestLoadResolvesDiscoveryProvider(t *testing.T) {
	cases := []struct {
		name, provider, key, secret, want string
		wantErr                           bool
	}{
		{name: "auto without keys falls back to Apple", provider: "", want: DiscoveryApple},
		{name: "explicit auto with keys uses Podcast Index", provider: "auto", key: "k", secret: "s", want: DiscoveryPodcastIndex},
		{name: "apple stays apple even with keys", provider: "Apple", key: "k", secret: "s", want: DiscoveryApple},
		{name: "off", provider: "off", want: DiscoveryOff},
		{name: "podcastindex with keys", provider: "podcastindex", key: "k", secret: "s", want: DiscoveryPodcastIndex},
		{name: "podcastindex without keys", provider: "podcastindex", wantErr: true},
		{name: "key without secret", provider: "auto", key: "k", wantErr: true},
		{name: "secret without key", provider: "apple", secret: "s", wantErr: true},
		{name: "unknown provider", provider: "spotify", wantErr: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("CASTDOCK_DISCOVERY_PROVIDER", tc.provider)
			t.Setenv("CASTDOCK_PODCASTINDEX_KEY", tc.key)
			t.Setenv("CASTDOCK_PODCASTINDEX_SECRET", tc.secret)
			cfg, err := Load()
			if tc.wantErr {
				if err == nil {
					t.Fatalf("Load() error = nil, want error (provider %q)", cfg.DiscoveryProvider)
				}
				return
			}
			if err != nil {
				t.Fatalf("Load() error = %v", err)
			}
			if cfg.DiscoveryProvider != tc.want {
				t.Fatalf("DiscoveryProvider = %q, want %q", cfg.DiscoveryProvider, tc.want)
			}
		})
	}
}
