package server

import (
	"net/http"
	"runtime"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/version"
)

type apiHistoryResponse struct {
	Items []apiEpisodeResponse `json:"items"`
}

type apiSystemResponse struct {
	Runtime       apiSystemRuntime       `json:"runtime"`
	Statistics    apiSystemStatistics    `json:"statistics"`
	Server        apiServerInternals     `json:"server"`
	NetworkEvents []networkEvent         `json:"networkEvents"`
	Configuration apiSystemConfiguration `json:"configuration"`
}

type apiSystemRuntime struct {
	ApplicationVersion string    `json:"applicationVersion"`
	GoVersion          string    `json:"goVersion"`
	StartedAt          time.Time `json:"startedAt"`
	Uptime             string    `json:"uptime"`
}

type apiSystemStatistics struct {
	FeedCount       int                    `json:"feedCount"`
	EpisodeCount    int                    `json:"episodeCount"`
	InboxCount      int                    `json:"inboxCount"`
	QueuedCount     int                    `json:"queuedCount"`
	ArchivedCount   int                    `json:"archivedCount"`
	CompletedCount  int                    `json:"completedCount"`
	InProgressCount int                    `json:"inProgressCount"`
	DatabaseBytes   int64                  `json:"databaseBytes"`
	LatestFeedScan  *time.Time             `json:"latestFeedScan,omitempty"`
	Listening       apiListeningStatistics `json:"listening"`
	Trivia          apiLibraryTrivia       `json:"trivia"`
	Chapters        apiChapterStatistics   `json:"chapters"`
	Formats         []apiFormatCount       `json:"formats"`
}

type apiSystemConfiguration struct {
	ListenAddress         string `json:"listenAddress"`
	DatabasePath          string `json:"databasePath"`
	RefreshInterval       string `json:"refreshInterval"`
	RefreshConcurrency    int    `json:"refreshConcurrency"`
	HTTPTimeout           string `json:"httpTimeout"`
	MaxFeedBytes          int64  `json:"maxFeedBytes"`
	MaxOPMLBytes          int64  `json:"maxOPMLBytes"`
	MaxOPMLFeeds          int    `json:"maxOPMLFeeds"`
	AllowPrivateFeeds     bool   `json:"allowPrivateFeeds"`
	LogLevel              string `json:"logLevel"`
	AccessLogEnabled      bool   `json:"accessLogEnabled"`
	AuthenticationEnabled bool   `json:"authenticationEnabled"`
	SessionTTL            string `json:"sessionTTL"`
	DiscoveryProvider     string `json:"discoveryProvider"`
	HostCheckEnabled      bool   `json:"hostCheckEnabled"`
	// AllowedHosts is never null, so clients can always list it.
	AllowedHosts []string `json:"allowedHosts"`
}

func (s *Server) apiHistory(w http.ResponseWriter, r *http.Request) {
	episodes, err := s.repository.PlayHistoryEpisodes(r.Context(), 20)
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	s.writeJSON(w, apiHistoryResponse{Items: apiEpisodes(episodes)})
}

func (s *Server) apiSystem(w http.ResponseWriter, r *http.Request) {
	statistics, err := s.repository.LibraryStatistics(r.Context())
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	internals, err := s.serverInternals(r.Context())
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	s.writeJSON(w, apiSystemResponse{
		Runtime: apiSystemRuntime{
			ApplicationVersion: version.String(), GoVersion: runtime.Version(),
			StartedAt: s.systemConfig.StartedAt, Uptime: formatUptime(time.Since(s.systemConfig.StartedAt)),
		},
		Statistics:    newAPISystemStatistics(statistics),
		Server:        internals,
		NetworkEvents: s.networkEvents.recent(),
		Configuration: newAPISystemConfiguration(s.systemConfig),
	})
}

func (s *Server) apiNetworkEventsStream(w http.ResponseWriter, r *http.Request) {
	s.networkEventsStream(w, r)
}

func newAPISystemStatistics(statistics podcast.LibraryStatistics) apiSystemStatistics {
	return apiSystemStatistics{
		FeedCount: statistics.FeedCount, EpisodeCount: statistics.EpisodeCount,
		InboxCount: statistics.InboxCount, QueuedCount: statistics.QueuedCount,
		ArchivedCount: statistics.ArchivedCount, CompletedCount: statistics.CompletedCount,
		InProgressCount: statistics.InProgressCount, DatabaseBytes: statistics.DatabaseBytes,
		LatestFeedScan: statistics.LatestFeedScan,
		Listening:      newAPIListeningStatistics(statistics.Listening), Trivia: newAPILibraryTrivia(statistics.Trivia),
		Chapters: newAPIChapterStatistics(statistics), Formats: newAPIFormats(statistics.Formats),
	}
}

func newAPISystemConfiguration(configuration SystemConfiguration) apiSystemConfiguration {
	return apiSystemConfiguration{
		ListenAddress: configuration.ListenAddress, DatabasePath: configuration.DatabasePath,
		RefreshInterval: configuration.RefreshInterval.String(), RefreshConcurrency: configuration.RefreshConcurrency,
		HTTPTimeout: configuration.HTTPTimeout.String(), MaxFeedBytes: configuration.MaxFeedBytes,
		MaxOPMLBytes: configuration.MaxOPMLBytes, MaxOPMLFeeds: configuration.MaxOPMLFeeds,
		AllowPrivateFeeds: configuration.AllowPrivateFeeds, LogLevel: configuration.LogLevel,
		AccessLogEnabled: configuration.AccessLogEnabled, AuthenticationEnabled: configuration.AuthenticationEnabled,
		SessionTTL: configuration.SessionTTL.String(), DiscoveryProvider: discoveryProviderLabel(configuration.DiscoveryProvider),
		HostCheckEnabled: configuration.HostCheckEnabled, AllowedHosts: append([]string{}, configuration.AllowedHosts...),
	}
}

func discoveryProviderLabel(provider string) string {
	if provider == "" {
		return "Off"
	}
	return provider
}
