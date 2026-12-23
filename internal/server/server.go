package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	apidocs "github.com/rlommers/castdock/api"
	authn "github.com/rlommers/castdock/internal/auth"
	"github.com/rlommers/castdock/internal/discovery"
	"github.com/rlommers/castdock/internal/playback"
	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/storage"
	"github.com/rlommers/castdock/internal/syndication"
	"github.com/rlommers/castdock/internal/traffic"
	webassets "github.com/rlommers/castdock/web"
)

type Repository interface {
	Health(context.Context) error
	ListFeeds(context.Context) ([]podcast.Feed, error)
	RecentEpisodes(context.Context, string, int, int) ([]podcast.Episode, error)
	PlayHistoryEpisodes(context.Context, int) ([]podcast.Episode, error)
	InboxEpisodes(context.Context) ([]podcast.Episode, error)
	Feed(context.Context, int64) (podcast.Feed, error)
	EpisodesForFeed(context.Context, int64, int, int) ([]podcast.Episode, error)
	EpisodesByState(context.Context, podcast.EpisodeState, string, int, int) ([]podcast.Episode, error)
	SearchEpisodes(context.Context, string, int, int) ([]podcast.Episode, error)
	QueuedEpisodes(context.Context) ([]podcast.Episode, error)
	CurrentPlayingEpisode(context.Context) (podcast.Episode, error)
	NextQueuedEpisode(context.Context) (podcast.Episode, error)
	Episode(context.Context, int64) (podcast.Episode, error)
	SetEpisodeState(context.Context, int64, podcast.EpisodeState) error
	QueueEpisode(context.Context, int64, *int) error
	ReorderQueuedEpisode(context.Context, int64, int) error
	MarkEpisodePlayed(context.Context, int64, time.Time) error
	SavePlayback(context.Context, playback.State) (bool, error)
	LibraryStatistics(context.Context) (podcast.LibraryStatistics, error)
	UpdateFeedPlaybackSpeed(context.Context, int64, float64) error
	DeleteFeed(context.Context, int64) error
	EpisodeChapters(context.Context, int64) (podcast.EpisodeChapters, error)
	ListSavedPodcasts(context.Context) ([]podcast.SavedPodcast, error)
	SavePodcast(context.Context, podcast.SavedPodcast) (podcast.SavedPodcast, bool, error)
	DeleteSavedPodcast(context.Context, int64) error
}

// ChapterRequester queues an on-demand chapter lookup without blocking.
type ChapterRequester interface {
	Request(episodeID int64)
}

type SystemConfiguration struct {
	StartedAt             time.Time
	ListenAddress         string
	DatabasePath          string
	RefreshInterval       time.Duration
	RefreshConcurrency    int
	HTTPTimeout           time.Duration
	MaxFeedBytes          int64
	MaxOPMLBytes          int64
	MaxOPMLFeeds          int
	AllowPrivateFeeds     bool
	LogLevel              string
	AccessLogEnabled      bool
	AuthenticationEnabled bool
	SessionTTL            time.Duration
	// DiscoveryProvider is the directory's display name, or empty when off.
	DiscoveryProvider string
	// HostCheckEnabled and AllowedHosts describe the Host check for the
	// System page; Options.CheckHost and Options.AllowedHosts configure it.
	HostCheckEnabled bool
	AllowedHosts     []string
}

type Options struct {
	MaxOPMLBytes   int64
	MaxOPMLFeeds   int
	AccessLog      bool
	SystemConfig   SystemConfiguration
	Authentication *authn.Manager
	Chapters       ChapterRequester
	// Discovery searches a podcast directory; nil disables discovery.
	Discovery *discovery.Service
	// Traffic measures client and upstream volume; nil keeps an in-memory
	// meter that is lost on restart.
	Traffic *traffic.Meter
	// CheckHost refuses requests whose Host header is not an IP address, a
	// local-only name, or one of AllowedHosts.
	CheckHost    bool
	AllowedHosts []string
}

type Server struct {
	repository     Repository
	syndication    *syndication.Service
	logger         *slog.Logger
	networkEvents  *networkEventStore
	maxOPMLBytes   int64
	maxOPMLFeeds   int
	accessLog      bool
	systemConfig   SystemConfiguration
	authentication *authn.Manager
	chapters       ChapterRequester
	discovery      *discovery.Service
	traffic        *traffic.Meter
	requests       requestCounters
	logins         *loginLimiter
	hosts          hostPolicy
	handler        http.Handler
	// streamsClosed ends long-lived streams on graceful shutdown, because
	// http.Server.Shutdown waits for active handlers but never cancels them.
	streamsClosed    chan struct{}
	closeStreamsOnce sync.Once
}

func New(repository Repository, service *syndication.Service, logger *slog.Logger, options Options) (*Server, error) {
	spa, err := newSPAHandler(webassets.Files)
	if err != nil {
		return nil, err
	}
	systemConfig := options.SystemConfig
	if systemConfig.StartedAt.IsZero() {
		systemConfig.StartedAt = time.Now()
	}
	authentication := options.Authentication
	if authentication == nil {
		authentication = authn.New("", "", time.Hour)
	}
	server := &Server{
		repository: repository, syndication: service, logger: logger,
		networkEvents: &networkEventStore{},
		maxOPMLBytes:  options.MaxOPMLBytes, maxOPMLFeeds: options.MaxOPMLFeeds, accessLog: options.AccessLog,
		systemConfig: systemConfig, authentication: authentication, chapters: options.Chapters,
		discovery: options.Discovery, traffic: options.Traffic,
		logins:        newLoginLimiter(),
		hosts:         newHostPolicy(options.CheckHost, options.AllowedHosts),
		streamsClosed: make(chan struct{}),
	}
	if server.traffic == nil {
		server.traffic = traffic.NewMeter(nil, logger)
	}
	openAPI, err := apidocs.Files.ReadFile("openapi.yaml")
	if err != nil {
		return nil, fmt.Errorf("read embedded OpenAPI document: %w", err)
	}
	mux := http.NewServeMux()
	server.registerRoutes(mux, openAPI, spa)
	server.handler = server.middleware(mux)
	return server, nil
}

func (s *Server) Handler() http.Handler { return s.handler }

// CloseStreams ends open event streams so a graceful shutdown need not wait
// for clients to disconnect; streams opened afterwards end at once. Register
// it with http.Server.RegisterOnShutdown. It is safe to call more than once.
func (s *Server) CloseStreams() {
	s.closeStreamsOnce.Do(func() { close(s.streamsClosed) })
}

// untilShutdown returns a context for work a handler does on behalf of its
// request that also ends when graceful shutdown starts. A feed fetch may take
// longer than the shutdown deadline, and http.Server.Shutdown waits for
// handlers without cancelling their request contexts.
func (s *Server) untilShutdown(parent context.Context) (context.Context, context.CancelFunc) {
	ctx, cancel := context.WithCancel(parent)
	go func() {
		select {
		case <-s.streamsClosed:
			cancel()
		case <-ctx.Done():
		}
	}()
	return ctx, cancel
}

func (s *Server) middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		started := time.Now()
		response := &responseMetrics{ResponseWriter: w, status: http.StatusOK}
		requestBody := &traffic.CountingReader{ReadCloser: http.NoBody}
		if r.Body != nil && r.Body != http.NoBody {
			requestBody.ReadCloser = r.Body
			r.Body = requestBody
		}
		contentSecurityPolicy := "default-src 'self'; img-src 'self' data: http: https:; media-src http: https:; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
		if strings.HasPrefix(r.URL.Path, "/swagger/") {
			contentSecurityPolicy = "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
		}
		response.Header().Set("Content-Security-Policy", contentSecurityPolicy)
		response.Header().Set("Referrer-Policy", "same-origin")
		response.Header().Set("X-Content-Type-Options", "nosniff")
		response.Header().Set("X-Frame-Options", "DENY")
		// Whether a response is gzipped depends on this request header, which
		// a cache between the client and CastDock has to know.
		response.Header().Add("Vary", "Accept-Encoding")
		if strings.HasPrefix(r.URL.Path, "/api/") {
			response.Header().Set("Cache-Control", "no-store")
		}
		defer func() {
			if recovered := recover(); recovered != nil {
				s.logger.Error("request panic", "panic", recovered, "method", r.Method, "path", r.URL.Path)
				http.Error(response, "internal server error", http.StatusInternalServerError)
			}
			if s.accessLog {
				s.logger.Info("http request",
					"method", r.Method,
					"path", r.URL.Path,
					"status", response.status,
					"response_bytes", response.bytes,
					"duration", time.Since(started),
				)
			}
			s.requests.record(response.status)
			if isClientNetworkRequest(r) {
				client, description := networkEventClient(r), networkEventDescription(r.Method, r.URL.Path)
				s.networkEvents.record(networkEvent{
					OccurredAt: time.Now(),
					Client:     client, Description: description,
					Method: r.Method, Path: r.URL.Path, Status: response.status,
				})
				s.traffic.Record(traffic.Sample{
					Direction: traffic.Client, Category: description, Client: trafficClientLabel(client),
					Failed: response.status >= 400, BytesIn: requestBody.Count(), BytesOut: int64(response.bytes),
					Duration: time.Since(started), At: started,
				})
			}
		}()
		if !s.hosts.allows(r.Host) {
			s.logger.Debug("request for a host that is not allowed rejected",
				"method", r.Method,
				"path", r.URL.Path,
				"request_host", r.Host,
			)
			if isStructuredAPIPath(r.URL.Path) {
				s.writeAPIError(response, http.StatusMisdirectedRequest, "host_not_allowed", hostNotAllowedMessage)
			} else {
				http.Error(response, hostNotAllowedMessage, http.StatusMisdirectedRequest)
			}
			return
		}
		if r.Method != http.MethodGet && r.Method != http.MethodHead && r.Method != http.MethodOptions {
			if !safeWriteRequest(r) {
				s.logger.Debug("cross-origin request rejected",
					"method", r.Method,
					"path", r.URL.Path,
					"request_host", r.Host,
					"origin_host", requestOriginHost(r),
					"sec_fetch_site", strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))),
				)
				if isStructuredAPIPath(r.URL.Path) {
					s.writeAPIError(response, http.StatusForbidden, "cross_origin_rejected", "Cross-origin writes are not allowed.")
				} else {
					http.Error(response, "cross-origin request rejected", http.StatusForbidden)
				}
				return
			}
		}
		if s.authentication.Enabled() && protectedPath(r.URL.Path) {
			authenticated, err := s.authenticated(r)
			if err != nil {
				validationErr := fmt.Errorf("validate session: %w", err)
				if isStructuredAPIPath(r.URL.Path) {
					s.apiInternalError(response, r, validationErr)
				} else {
					s.internalError(response, r, validationErr)
				}
				return
			}
			if !authenticated {
				if strings.HasPrefix(r.URL.Path, "/api/") {
					if isStructuredAPIPath(r.URL.Path) {
						s.writeAPIError(response, http.StatusUnauthorized, "authentication_required", "Authentication is required.")
					} else {
						http.Error(response, "authentication required", http.StatusUnauthorized)
					}
					return
				}
				http.Error(response, "authentication required", http.StatusUnauthorized)
				return
			}
		}
		if !compressionWanted(r) {
			next.ServeHTTP(response, r)
			return
		}
		// Only what the handlers below write is compressed; the refusals
		// above are a few bytes each. Deferred after the block that records
		// the request, so it runs first and the recorded bytes are complete.
		compressed := &compressedResponse{ResponseWriter: response}
		defer compressed.finish()
		next.ServeHTTP(compressed, r)
	})
}

const sessionCookieName = "castdock_session"

func protectedPath(path string) bool {
	if path == "/api/session" || path == "/healthz" {
		return false
	}
	return strings.HasPrefix(path, "/api/") || path == "/swagger" || strings.HasPrefix(path, "/swagger/")
}

func (s *Server) authenticated(r *http.Request) (bool, error) {
	cookie, err := r.Cookie(sessionCookieName)
	if err != nil {
		return false, nil
	}
	return s.authentication.Valid(r.Context(), cookie.Value)
}

func (s *Server) createAPISession(w http.ResponseWriter, r *http.Request) {
	if !s.authentication.Enabled() {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	decoder := json.NewDecoder(io.LimitReader(r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	var request apiSessionRequest
	if err := decoder.Decode(&request); err != nil {
		http.Error(w, "invalid login payload", http.StatusBadRequest)
		return
	}
	remoteAddress := remoteHost(r.RemoteAddr)
	if wait := s.logins.admit(remoteAddress); wait > 0 {
		s.logger.Debug("API login attempt limited", "remote_address", remoteAddress)
		w.Header().Set("Retry-After", strconv.Itoa(int(wait/time.Second)+1))
		http.Error(w, "too many login attempts; try again later", http.StatusTooManyRequests)
		return
	}
	if !s.authentication.Authenticate(request.Username, request.Password) {
		time.Sleep(250 * time.Millisecond)
		s.logger.Warn("API login failed", "remote_address", remoteAddress, "client", networkEventClient(r))
		http.Error(w, "invalid username or password", http.StatusUnauthorized)
		return
	}
	s.logins.succeeded(remoteAddress)
	token, err := s.authentication.CreateSession(r.Context())
	if err != nil {
		s.internalError(w, r, fmt.Errorf("create API session: %w", err))
		return
	}
	s.setSessionCookie(w, r, token)
	s.logger.Info("API login succeeded", "remote_address", remoteAddress, "client", networkEventClient(r))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) deleteAPISession(w http.ResponseWriter, r *http.Request) {
	if cookie, err := r.Cookie(sessionCookieName); err == nil {
		if err := s.authentication.Revoke(r.Context(), cookie.Value); err != nil {
			s.internalError(w, r, fmt.Errorf("revoke session: %w", err))
			return
		}
	}
	s.clearSessionCookie(w, r)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) setSessionCookie(w http.ResponseWriter, r *http.Request, token string) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookieName, Value: token, Path: "/", MaxAge: int(s.authentication.TTL().Seconds()),
		HttpOnly: true, Secure: requestIsHTTPS(r), SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name: sessionCookieName, Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: requestIsHTTPS(r), SameSite: http.SameSiteLaxMode,
	})
}

func requestIsHTTPS(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https")
}

func remoteHost(address string) string {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return address
	}
	return host
}

type responseMetrics struct {
	http.ResponseWriter
	status      int
	bytes       int
	wroteHeader bool
}

func (w *responseMetrics) WriteHeader(status int) {
	if w.wroteHeader {
		return
	}
	w.wroteHeader = true
	w.status = status
	w.ResponseWriter.WriteHeader(status)
}

func (w *responseMetrics) Write(contents []byte) (int, error) {
	if !w.wroteHeader {
		w.wroteHeader = true
	}
	written, err := w.ResponseWriter.Write(contents)
	w.bytes += written
	return written, err
}

// Unwrap lets http.ResponseController reach the connection, which the event
// stream needs to move its write deadline.
func (w *responseMetrics) Unwrap() http.ResponseWriter { return w.ResponseWriter }

func (w *responseMetrics) Flush() {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	if flusher, ok := w.ResponseWriter.(http.Flusher); ok {
		flusher.Flush()
	}
}

func sameOrigin(r *http.Request) bool {
	switch strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Site"))) {
	case "same-origin":
		return true
	case "cross-site":
		return false
	}
	source := r.Header.Get("Origin")
	if source == "" {
		source = r.Header.Get("Referer")
	}
	if source == "" {
		return false
	}
	parsed, err := url.Parse(source)
	return err == nil && strings.EqualFold(parsed.Host, r.Host)
}

func safeWriteRequest(r *http.Request) bool {
	if strings.HasPrefix(r.URL.Path, "/api/") && r.Header.Get("Origin") == "" && strings.TrimSpace(r.Header.Get("X-CastDock-Client")) != "" {
		return true
	}
	return sameOrigin(r)
}

func requestOriginHost(r *http.Request) string {
	source := r.Header.Get("Origin")
	if source == "" {
		source = r.Header.Get("Referer")
	}
	parsed, err := url.Parse(source)
	if err != nil {
		return ""
	}
	return parsed.Host
}

func (s *Server) apiHome(w http.ResponseWriter, r *http.Request) {
	inbox, err := s.repository.InboxEpisodes(r.Context())
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	queued, err := s.repository.QueuedEpisodes(r.Context())
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	response := apiHomeResponse{Inbox: apiEpisodes(inbox), UpNext: apiEpisodes(queued)}
	currentPlaying, err := s.repository.CurrentPlayingEpisode(r.Context())
	if err != nil && !errors.Is(err, storage.ErrNotFound) {
		s.internalError(w, r, err)
		return
	}
	if err == nil {
		converted := newAPIEpisode(currentPlaying)
		response.CurrentPlaying = &converted
	}
	s.writeJSON(w, response)
}

func (s *Server) apiEpisodeDetail(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	episode, err := s.repository.Episode(r.Context(), id)
	if errors.Is(err, storage.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	s.writeJSON(w, newAPIEpisode(episode))
}

// apiEpisodeChapters returns stored chapters. A pending lookup is queued for
// the background chapter service; the request never fetches remote data.
func (s *Server) apiEpisodeChapters(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	chapters, err := s.repository.EpisodeChapters(r.Context(), id)
	if errors.Is(err, storage.ErrNotFound) {
		http.NotFound(w, r)
		return
	}
	if err != nil {
		s.internalError(w, r, err)
		return
	}
	if chapters.Status == podcast.ChapterStatusPending && s.chapters != nil {
		s.chapters.Request(id)
	}
	s.writeJSON(w, newAPIEpisodeChapters(chapters))
}

func (s *Server) apiQueueEpisode(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	var targetPosition *int
	decoder := json.NewDecoder(io.LimitReader(r.Body, 4096))
	decoder.DisallowUnknownFields()
	var request struct {
		TargetPosition int `json:"targetPosition"`
	}
	err := decoder.Decode(&request)
	if err != nil && !errors.Is(err, io.EOF) {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_queue_placement", "Provide a positive targetPosition in one JSON request object.")
		return
	}
	if err == nil {
		if request.TargetPosition <= 0 {
			s.writeAPIError(w, http.StatusBadRequest, "invalid_queue_placement", "targetPosition must be a positive integer.")
			return
		}
		if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
			s.writeAPIError(w, http.StatusBadRequest, "invalid_queue_placement", "Provide one JSON request object.")
			return
		}
		targetPosition = &request.TargetPosition
	}
	if err := s.repository.QueueEpisode(r.Context(), id, targetPosition); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			s.writeAPIError(w, http.StatusNotFound, "episode_not_found", "Episode not found.")
			return
		}
		if errors.Is(err, storage.ErrInvalidQueuePosition) {
			s.writeAPIError(w, http.StatusBadRequest, "invalid_queue_placement", err.Error())
			return
		}
		s.internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) apiArchiveEpisode(w http.ResponseWriter, r *http.Request) {
	s.apiSetEpisodeState(w, r, podcast.EpisodeStateArchived)
}

func (s *Server) apiSetEpisodeState(w http.ResponseWriter, r *http.Request, state podcast.EpisodeState) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	if err := s.repository.SetEpisodeState(r.Context(), id, state); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			http.NotFound(w, r)
			return
		}
		s.internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) apiMarkEpisodePlayed(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	clientUpdatedAt, ok := playedRequestTime(r, time.Now())
	if !ok {
		http.Error(w, "invalid played payload", http.StatusBadRequest)
		return
	}
	if err := s.repository.MarkEpisodePlayed(r.Context(), id, clientUpdatedAt); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			http.NotFound(w, r)
			return
		}
		s.internalError(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// playbackClockSkew is how far a client timestamp may be from the server's
// clock and still be used.
const playbackClockSkew = 10 * time.Minute

type playedRequest struct {
	ClientUpdatedAt time.Time `json:"clientUpdatedAt"`
}

// playedRequestTime reads the optional body of a "mark as played" request. The
// body may be absent or empty (clients from before the timestamp existed). The
// result is the zero time, meaning "use the server's clock", when the client
// sent no timestamp or one too far from the server's clock to be trusted:
// unlike a playback save, the action itself is never refused over a clock.
// It reports false only for a body that is not the documented object.
func playedRequestTime(r *http.Request, now time.Time) (time.Time, bool) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 4096))
	if err != nil {
		return time.Time{}, false
	}
	if len(bytes.TrimSpace(body)) == 0 {
		return time.Time{}, true
	}
	decoder := json.NewDecoder(bytes.NewReader(body))
	decoder.DisallowUnknownFields()
	var request playedRequest
	if err := decoder.Decode(&request); err != nil {
		return time.Time{}, false
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return time.Time{}, false
	}
	at := request.ClientUpdatedAt
	if at.Before(now.Add(-playbackClockSkew)) || at.After(now.Add(playbackClockSkew)) {
		return time.Time{}, true
	}
	return at, true
}

type playbackOptionsRequest struct {
	PlaybackSpeed float64 `json:"playbackSpeed"`
}

func (s *Server) apiUpdateFeedPlaybackOptions(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	decoder := json.NewDecoder(io.LimitReader(r.Body, 4096))
	decoder.DisallowUnknownFields()
	var request playbackOptionsRequest
	if err := decoder.Decode(&request); err != nil {
		http.Error(w, "invalid playback options payload", http.StatusBadRequest)
		return
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		http.Error(w, "invalid playback options payload", http.StatusBadRequest)
		return
	}
	if !podcast.ValidPlaybackSpeed(request.PlaybackSpeed) {
		http.Error(w, "playback speed must be between 0.5 and 3.0", http.StatusBadRequest)
		return
	}
	if err := s.repository.UpdateFeedPlaybackSpeed(r.Context(), id, request.PlaybackSpeed); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			http.NotFound(w, r)
			return
		}
		s.internalError(w, r, err)
		return
	}
	s.logger.Debug("feed playback options updated", "feed_id", id, "playback_speed", request.PlaybackSpeed, "client", r.Header.Get("X-CastDock-Client"))
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) writeJSON(w http.ResponseWriter, value any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(value); err != nil {
		s.logger.Error("write JSON response", "error", err)
	}
}

func (s *Server) networkEventsStream(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("X-Accel-Buffering", "no")

	updates, unsubscribe := s.networkEvents.subscribe()
	defer unsubscribe()
	keepalive := time.NewTicker(networkEventKeepaliveInterval)
	defer keepalive.Stop()
	// http.Server.WriteTimeout is one deadline for the whole response, which
	// would cut a stream off mid-event. Each write gets its own deadline
	// instead, so a stalled client still cannot hold the handler forever.
	controller := http.NewResponseController(w)
	extendWriteDeadline := func() {
		// Not every ResponseWriter has a deadline to move; such a writer has none to hit either.
		_ = controller.SetWriteDeadline(time.Now().Add(networkEventWriteTimeout))
	}
	writeSnapshot := func() bool {
		payload, err := json.Marshal(s.networkEvents.recent())
		if err != nil {
			s.logger.Error("encode network event stream", "error", err)
			return false
		}
		extendWriteDeadline()
		if _, err := fmt.Fprintf(w, "event: network-events\ndata: %s\n\n", payload); err != nil {
			return false
		}
		flusher.Flush()
		return true
	}
	if !writeSnapshot() {
		return
	}
	for {
		select {
		case <-r.Context().Done():
			return
		case <-s.streamsClosed:
			return
		case <-updates:
			if !s.networkEventStreamSessionValid(r) {
				return
			}
			if !writeSnapshot() {
				return
			}
		case <-keepalive.C:
			if !s.networkEventStreamSessionValid(r) {
				return
			}
			extendWriteDeadline()
			if _, err := io.WriteString(w, ": keepalive\n\n"); err != nil {
				return
			}
			flusher.Flush()
		}
	}
}

func (s *Server) networkEventStreamSessionValid(r *http.Request) bool {
	if !s.authentication.Enabled() {
		return true
	}
	authenticated, err := s.authenticated(r)
	if err != nil {
		s.logger.Error("revalidate network event stream session", "error", err)
		return false
	}
	return authenticated
}

func isStructuredAPIPath(path string) bool {
	return isLibraryAPIPath(path) || path == "/api/discover" || strings.HasPrefix(path, "/api/discover/") || path == "/api/saved-podcasts" || strings.HasPrefix(path, "/api/saved-podcasts/") || path == "/api/history" || path == "/api/system" || path == "/api/system/network-events/stream" || path == "/api/system/traffic"
}

func formatUptime(value time.Duration) string {
	if value < 0 {
		value = 0
	}
	days := int(value / (24 * time.Hour))
	hours := int(value/time.Hour) % 24
	minutes := int(value/time.Minute) % 60
	if days > 0 {
		return fmt.Sprintf("%dd %dh %dm", days, hours, minutes)
	}
	if hours > 0 {
		return fmt.Sprintf("%dh %dm", hours, minutes)
	}
	return fmt.Sprintf("%dm", minutes)
}

type queueReorderRequest struct {
	EpisodeID      int64 `json:"episodeId"`
	TargetPosition int   `json:"targetPosition"`
}

func (s *Server) reorderQueue(w http.ResponseWriter, r *http.Request) {
	decoder := json.NewDecoder(io.LimitReader(r.Body, 4096))
	decoder.DisallowUnknownFields()
	var request queueReorderRequest
	if err := decoder.Decode(&request); err != nil || request.EpisodeID <= 0 || request.TargetPosition <= 0 {
		http.Error(w, "invalid queue reorder payload", http.StatusBadRequest)
		return
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		http.Error(w, "invalid queue reorder payload", http.StatusBadRequest)
		return
	}
	if err := s.repository.ReorderQueuedEpisode(r.Context(), request.EpisodeID, request.TargetPosition); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			http.NotFound(w, r)
			return
		}
		if errors.Is(err, storage.ErrInvalidQueuePosition) {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		s.internalError(w, r, err)
		return
	}
	s.logger.Debug("queue reordered by drag and drop", "episode_id", request.EpisodeID, "target_position", request.TargetPosition)
	w.WriteHeader(http.StatusNoContent)
}

type playbackRequest struct {
	Position        float64   `json:"position"`
	Duration        float64   `json:"duration"`
	Completed       bool      `json:"completed"`
	Playing         bool      `json:"playing"`
	ClientUpdatedAt time.Time `json:"clientUpdatedAt"`
}

func (s *Server) savePlayback(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r)
	if !ok {
		return
	}
	decoder := json.NewDecoder(io.LimitReader(r.Body, 4096))
	decoder.DisallowUnknownFields()
	var request playbackRequest
	if err := decoder.Decode(&request); err != nil {
		http.Error(w, "invalid playback payload", http.StatusBadRequest)
		return
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		http.Error(w, "invalid playback payload", http.StatusBadRequest)
		return
	}
	now := time.Now()
	if request.ClientUpdatedAt.IsZero() || request.ClientUpdatedAt.Before(now.Add(-playbackClockSkew)) || request.ClientUpdatedAt.After(now.Add(playbackClockSkew)) {
		http.Error(w, "invalid client timestamp", http.StatusBadRequest)
		return
	}
	state := playback.State{
		EpisodeID: id, Position: request.Position, Duration: request.Duration,
		Completed: request.Completed, Playing: request.Playing, ClientUpdatedAt: request.ClientUpdatedAt,
	}
	advanceQueue, err := s.repository.SavePlayback(r.Context(), state)
	if err != nil {
		if errors.Is(err, playback.ErrInvalidEpisode) || errors.Is(err, playback.ErrInvalidPosition) {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		// A client can still be playing an episode whose feed was unsubscribed elsewhere.
		if errors.Is(err, storage.ErrNotFound) {
			http.NotFound(w, r)
			return
		}
		s.internalError(w, r, err)
		return
	}
	s.logger.Debug("playback position saved",
		"episode_id", id,
		"position_seconds", request.Position,
		"duration_seconds", request.Duration,
		"completed", request.Completed,
		"playing", request.Playing,
		"client_updated_at", request.ClientUpdatedAt,
	)
	response := struct {
		NextEpisodeURL string `json:"nextEpisodeUrl,omitempty"`
	}{}
	if advanceQueue {
		next, err := s.repository.NextQueuedEpisode(r.Context())
		if err != nil && !errors.Is(err, storage.ErrNotFound) {
			s.internalError(w, r, err)
			return
		}
		if err == nil {
			response.NextEpisodeURL = fmt.Sprintf("/episodes/%d", next.ID)
			s.logger.Debug("advancing queue", "completed_episode_id", id, "next_episode_id", next.ID)
		}
	}
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(response); err != nil {
		s.logger.Error("write playback response", "error", err)
	}
}

func (s *Server) health(w http.ResponseWriter, r *http.Request) {
	if err := s.repository.Health(r.Context()); err != nil {
		http.Error(w, "unhealthy", http.StatusServiceUnavailable)
		return
	}
	w.Header().Set("Content-Type", "text/plain; charset=utf-8")
	w.Write([]byte("ok\n"))
}

func (s *Server) internalError(w http.ResponseWriter, r *http.Request, err error) {
	s.logger.Error("request failed", "method", r.Method, "path", r.URL.Path, "error", err)
	http.Error(w, "internal server error", http.StatusInternalServerError)
}

func pathID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		http.NotFound(w, r)
		return 0, false
	}
	return id, true
}
