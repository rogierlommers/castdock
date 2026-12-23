package server

import (
	"net/http"
	"strings"
	"sync"
	"time"
)

const networkEventLimit = 50

var networkEventKeepaliveInterval = 15 * time.Second

// networkEventWriteTimeout is how long one write to an event stream may take
// before the client is considered stalled.
const networkEventWriteTimeout = 30 * time.Second

type networkEvent struct {
	OccurredAt  time.Time `json:"occurredAt"`
	Client      string    `json:"client"`
	Description string    `json:"description"`
	Method      string    `json:"method"`
	Path        string    `json:"path"`
	Status      int       `json:"status"`
}

type networkEventStore struct {
	mu          sync.RWMutex
	events      []networkEvent
	subscribers map[chan struct{}]struct{}
}

func (s *networkEventStore) record(event networkEvent) {
	s.mu.Lock()
	defer s.mu.Unlock()
	event.Client = boundedNetworkEventField(event.Client, 64)
	event.Description = boundedNetworkEventField(event.Description, 128)
	event.Method = boundedNetworkEventField(event.Method, 16)
	event.Path = boundedNetworkEventField(event.Path, 256)

	s.events = append(s.events, event)
	if len(s.events) > networkEventLimit {
		copy(s.events, s.events[len(s.events)-networkEventLimit:])
		s.events = s.events[:networkEventLimit]
	}
	for subscriber := range s.subscribers {
		select {
		case subscriber <- struct{}{}:
		default:
		}
	}
}

func (s *networkEventStore) recent() []networkEvent {
	s.mu.RLock()
	defer s.mu.RUnlock()

	recent := make([]networkEvent, len(s.events))
	for index := range s.events {
		recent[index] = s.events[len(s.events)-1-index]
	}
	return recent
}

func (s *networkEventStore) subscribe() (<-chan struct{}, func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.subscribers == nil {
		s.subscribers = make(map[chan struct{}]struct{})
	}
	updates := make(chan struct{}, 1)
	s.subscribers[updates] = struct{}{}
	return updates, func() {
		s.mu.Lock()
		delete(s.subscribers, updates)
		s.mu.Unlock()
	}
}

func isClientNetworkRequest(r *http.Request) bool {
	if r.URL.Path == "/api/openapi.yaml" {
		return false
	}
	return strings.HasPrefix(r.URL.Path, "/api/") || strings.TrimSpace(r.Header.Get("X-CastDock-Client")) != ""
}

func networkEventClient(r *http.Request) string {
	client := strings.TrimSpace(r.Header.Get("X-CastDock-Client"))
	if client == "" {
		if r.Header.Get("Sec-Fetch-Site") != "" || r.Header.Get("Origin") != "" || r.Header.Get("Referer") != "" {
			return "web"
		}
		return "unknown"
	}
	client = strings.Join(strings.Fields(client), " ")
	const maxClientLength = 64
	if len(client) > maxClientLength {
		client = client[:maxClientLength]
	}
	return client
}

// trafficClientLabel maps a client name onto the fixed labels traffic
// statistics are keyed by. The name comes from a caller-supplied header, also
// on requests that fail authentication, so it must not create rows of its own.
func trafficClientLabel(client string) string {
	switch label := strings.ToLower(client); label {
	case "web", "ios", "macos", "android", "cli", "unknown":
		return label
	default:
		return "other"
	}
}

func networkEventDescription(method, path string) string {
	switch {
	case method == http.MethodPost && path == "/api/session":
		return "Session started"
	case method == http.MethodDelete && path == "/api/session":
		return "Session ended"
	case method == http.MethodGet && path == "/api/home":
		return "Home synchronized"
	case method == http.MethodGet && path == "/api/history":
		return "Play History synchronized"
	case method == http.MethodGet && path == "/api/system":
		return "System synchronized"
	case method == http.MethodGet && path == "/api/system/traffic":
		return "Traffic statistics synchronized"
	case method == http.MethodGet && path == "/api/system/network-events/stream":
		return "System network events streamed"
	case method == http.MethodGet && path == "/api/discover/search":
		return "Podcast directory searched"
	case method == http.MethodGet && path == "/api/discover/preview":
		return "Podcast previewed"
	case method == http.MethodGet && strings.HasPrefix(path, "/api/discover"):
		return "Podcast directory browsed"
	case method == http.MethodGet && path == "/api/saved-podcasts":
		return "Saved podcasts synchronized"
	case method == http.MethodPost && path == "/api/saved-podcasts":
		return "Podcast saved for later"
	case method == http.MethodDelete && strings.HasPrefix(path, "/api/saved-podcasts/"):
		return "Saved podcast removed"
	case method == http.MethodGet && path == "/healthz":
		return "Health checked"
	case method == http.MethodDelete && strings.HasPrefix(path, "/api/feeds/"):
		return "Subscription removed"
	case method == http.MethodPost && path == "/api/feeds":
		return "Subscription added"
	case method == http.MethodGet && path == "/api/feeds":
		return "Subscriptions synchronized"
	case method == http.MethodPost && path == "/api/feeds/refresh":
		return "Library refresh started"
	case method == http.MethodPost && strings.HasPrefix(path, "/api/feeds/") && strings.HasSuffix(path, "/refresh"):
		return "Subscription refreshed"
	case method == http.MethodPost && strings.HasPrefix(path, "/api/feeds/") && strings.HasSuffix(path, "/playback-options"):
		return "Playback speed saved"
	case method == http.MethodGet && strings.HasPrefix(path, "/api/feeds/"):
		return "Subscription synchronized"
	case method == http.MethodPost && path == "/api/library/import":
		return "OPML imported"
	case method == http.MethodGet && path == "/api/library/import":
		return "OPML import progress checked"
	case method == http.MethodGet && path == "/api/library/export.opml":
		return "OPML exported"
	case method == http.MethodGet && path == "/api/episodes/recent":
		return "Recent episodes synchronized"
	case method == http.MethodGet && path == "/api/episodes/archive":
		return "Archive synchronized"
	case method == http.MethodGet && path == "/api/episodes/search":
		return "Episodes searched"
	case method == http.MethodGet && path == "/api/session":
		return "Session checked"
	case method == http.MethodPost && path == "/api/queue/reorder":
		return "Up Next reordered"
	case method == http.MethodPost && strings.HasSuffix(path, "/playback"):
		return "Playback timestamp saved"
	case method == http.MethodPost && strings.HasSuffix(path, "/queue"):
		return "Episode queued"
	case method == http.MethodPost && strings.HasSuffix(path, "/archive"):
		return "Episode archived"
	case method == http.MethodPost && strings.HasSuffix(path, "/played"):
		return "Episode marked as played"
	case method == http.MethodGet && strings.HasPrefix(path, "/api/episodes/") && strings.HasSuffix(path, "/chapters"):
		return "Chapters synchronized"
	case method == http.MethodGet && strings.HasPrefix(path, "/api/episodes/"):
		return "Episode synchronized"
	default:
		return "Client request"
	}
}

func boundedNetworkEventField(value string, limit int) string {
	value = strings.Join(strings.Fields(value), " ")
	runes := []rune(value)
	if len(runes) > limit {
		value = string(runes[:limit])
	}
	return value
}
