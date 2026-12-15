package server

import (
	"context"
	"errors"
	"net/http"
	"runtime"
	"sync/atomic"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/storage"
	"github.com/rlommers/castdock/internal/traffic"
)

// requestCounters count every request this process served.
type requestCounters struct {
	total        atomic.Int64
	clientErrors atomic.Int64
	serverErrors atomic.Int64
}

func (c *requestCounters) record(status int) {
	c.total.Add(1)
	switch {
	case status >= 500:
		c.serverErrors.Add(1)
	case status >= 400:
		c.clientErrors.Add(1)
	}
}

// databaseInternalsReader is implemented by the SQLite store; test
// repositories may leave it out.
type databaseInternalsReader interface {
	DatabaseInternals(context.Context) (storage.DatabaseInternals, error)
}

type apiListeningStatistics struct {
	ListenedSeconds       float64              `json:"listenedSeconds"`
	LibrarySeconds        float64              `json:"librarySeconds"`
	InboxRemainingSeconds float64              `json:"inboxRemainingSeconds"`
	QueueRemainingSeconds float64              `json:"queueRemainingSeconds"`
	AverageEpisodeSeconds float64              `json:"averageEpisodeSeconds"`
	LongestEpisode        *apiEpisodeHighlight `json:"longestEpisode,omitempty"`
}

type apiLibraryTrivia struct {
	OldestEpisode          *apiEpisodeHighlight `json:"oldestEpisode,omitempty"`
	NewestEpisode          *apiEpisodeHighlight `json:"newestEpisode,omitempty"`
	BusiestFeed            *apiFeedHighlight    `json:"busiestFeed,omitempty"`
	EpisodesLast30Days     int                  `json:"episodesLast30Days"`
	StaleFeedCount         int                  `json:"staleFeedCount"`
	FailingFeedCount       int                  `json:"failingFeedCount"`
	AverageEpisodesPerFeed float64              `json:"averageEpisodesPerFeed"`
}

type apiEpisodeHighlight struct {
	EpisodeID       int64      `json:"episodeId"`
	Title           string     `json:"title"`
	FeedTitle       string     `json:"feedTitle"`
	PublishedAt     *time.Time `json:"publishedAt,omitempty"`
	DurationSeconds int        `json:"durationSeconds"`
}

type apiFeedHighlight struct {
	FeedID       int64  `json:"feedId"`
	Title        string `json:"title"`
	EpisodeCount int    `json:"episodeCount"`
}

type apiChapterStatistics struct {
	Podlove int `json:"podlove"`
	JSON    int `json:"json"`
	ID3     int `json:"id3"`
	Pending int `json:"pending"`
	None    int `json:"none"`
	Failed  int `json:"failed"`
}

type apiFormatCount struct {
	Type  string `json:"type"`
	Count int    `json:"count"`
}

type apiServerInternals struct {
	Goroutines        int    `json:"goroutines"`
	HeapInUseBytes    uint64 `json:"heapInUseBytes"`
	TotalAllocBytes   uint64 `json:"totalAllocBytes"`
	GCCycles          uint32 `json:"gcCycles"`
	CPUs              int    `json:"cpus"`
	RequestsServed    int64  `json:"requestsServed"`
	ClientErrors      int64  `json:"clientErrors"`
	ServerErrors      int64  `json:"serverErrors"`
	SQLiteVersion     string `json:"sqliteVersion,omitempty"`
	JournalMode       string `json:"journalMode,omitempty"`
	DatabasePageSize  int64  `json:"databasePageSize"`
	DatabasePages     int64  `json:"databasePages"`
	DatabaseFreePages int64  `json:"databaseFreePages"`
}

func (s *Server) serverInternals(ctx context.Context) (apiServerInternals, error) {
	var memory runtime.MemStats
	runtime.ReadMemStats(&memory)
	internals := apiServerInternals{
		Goroutines: runtime.NumGoroutine(), HeapInUseBytes: memory.HeapInuse, TotalAllocBytes: memory.TotalAlloc,
		GCCycles: memory.NumGC, CPUs: runtime.NumCPU(),
		RequestsServed: s.requests.total.Load(), ClientErrors: s.requests.clientErrors.Load(), ServerErrors: s.requests.serverErrors.Load(),
	}
	if reader, ok := s.repository.(databaseInternalsReader); ok {
		database, err := reader.DatabaseInternals(ctx)
		if err != nil {
			return apiServerInternals{}, err
		}
		internals.SQLiteVersion, internals.JournalMode = database.SQLiteVersion, database.JournalMode
		internals.DatabasePageSize, internals.DatabasePages, internals.DatabaseFreePages = database.PageSize, database.PageCount, database.FreelistPages
	}
	return internals, nil
}

func newAPIListeningStatistics(listening podcast.ListeningStatistics) apiListeningStatistics {
	return apiListeningStatistics{
		ListenedSeconds: listening.ListenedSeconds, LibrarySeconds: listening.LibrarySeconds,
		InboxRemainingSeconds: listening.InboxRemainingSeconds, QueueRemainingSeconds: listening.QueueRemainingSeconds,
		AverageEpisodeSeconds: listening.AverageEpisodeSeconds, LongestEpisode: newAPIEpisodeHighlight(listening.LongestEpisode),
	}
}

func newAPILibraryTrivia(trivia podcast.LibraryTrivia) apiLibraryTrivia {
	result := apiLibraryTrivia{
		OldestEpisode: newAPIEpisodeHighlight(trivia.OldestEpisode), NewestEpisode: newAPIEpisodeHighlight(trivia.NewestEpisode),
		EpisodesLast30Days: trivia.EpisodesLast30Days, StaleFeedCount: trivia.StaleFeedCount,
		FailingFeedCount: trivia.FailingFeedCount, AverageEpisodesPerFeed: trivia.AverageEpisodesPerFeed,
	}
	if trivia.BusiestFeed != nil {
		result.BusiestFeed = &apiFeedHighlight{FeedID: trivia.BusiestFeed.FeedID, Title: trivia.BusiestFeed.Title, EpisodeCount: trivia.BusiestFeed.EpisodeCount}
	}
	return result
}

func newAPIEpisodeHighlight(highlight *podcast.EpisodeHighlight) *apiEpisodeHighlight {
	if highlight == nil {
		return nil
	}
	return &apiEpisodeHighlight{
		EpisodeID: highlight.EpisodeID, Title: highlight.Title, FeedTitle: highlight.FeedTitle,
		PublishedAt: highlight.PublishedAt, DurationSeconds: highlight.DurationSeconds,
	}
}

func newAPIChapterStatistics(statistics podcast.LibraryStatistics) apiChapterStatistics {
	return apiChapterStatistics{
		Podlove: statistics.ChapterSources[podcast.ChapterSourcePSC], JSON: statistics.ChapterSources[podcast.ChapterSourceJSON],
		ID3: statistics.ChapterSources[podcast.ChapterSourceID3], Pending: statistics.ChapterStatuses["pending"],
		None: statistics.ChapterStatuses["none"], Failed: statistics.ChapterStatuses["failed"],
	}
}

func newAPIFormats(formats []podcast.FormatCount) []apiFormatCount {
	result := make([]apiFormatCount, 0, len(formats))
	for _, format := range formats {
		result = append(result, apiFormatCount{Type: format.Type, Count: format.Count})
	}
	return result
}

type apiTrafficResponse struct {
	Range         string               `json:"range"`
	BucketSeconds int64                `json:"bucketSeconds"`
	Since         time.Time            `json:"since"`
	Client        apiTrafficTotals     `json:"client"`
	Upstream      apiTrafficTotals     `json:"upstream"`
	Series        []apiTrafficPoint    `json:"series"`
	Categories    []apiTrafficCategory `json:"categories"`
	Clients       []apiTrafficClient   `json:"clients"`
}

type apiTrafficTotals struct {
	Requests      int64 `json:"requests"`
	Errors        int64 `json:"errors"`
	BytesIn       int64 `json:"bytesIn"`
	BytesOut      int64 `json:"bytesOut"`
	AverageMillis int64 `json:"averageMillis"`
}

type apiTrafficPoint struct {
	Start         time.Time `json:"start"`
	ClientBytes   int64     `json:"clientBytes"`
	UpstreamBytes int64     `json:"upstreamBytes"`
}

type apiTrafficCategory struct {
	Direction string `json:"direction"`
	Category  string `json:"category"`
	apiTrafficTotals
}

type apiTrafficClient struct {
	Client string `json:"client"`
	apiTrafficTotals
}

func newAPITrafficTotals(totals traffic.Totals) apiTrafficTotals {
	return apiTrafficTotals{
		Requests: totals.Requests, Errors: totals.Errors, BytesIn: totals.BytesIn, BytesOut: totals.BytesOut,
		AverageMillis: totals.AverageMillis(),
	}
}

func (s *Server) apiSystemTraffic(w http.ResponseWriter, r *http.Request) {
	window, err := traffic.ParseRange(r.URL.Query().Get("range"))
	if err != nil {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_query", "Range must be 24h, 7d or 30d.")
		return
	}
	report, err := s.traffic.Report(r.Context(), window)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return
		}
		s.apiInternalError(w, r, err)
		return
	}
	response := apiTrafficResponse{
		Range: string(report.Range), BucketSeconds: int64(report.BucketSize / time.Second), Since: report.Since,
		Client: newAPITrafficTotals(report.Client), Upstream: newAPITrafficTotals(report.Upstream),
		Series:     make([]apiTrafficPoint, 0, len(report.Series)),
		Categories: make([]apiTrafficCategory, 0, len(report.Categories)),
		Clients:    make([]apiTrafficClient, 0, len(report.Clients)),
	}
	for _, point := range report.Series {
		response.Series = append(response.Series, apiTrafficPoint{Start: point.Start, ClientBytes: point.ClientBytes, UpstreamBytes: point.UpstreamBytes})
	}
	for _, category := range report.Categories {
		response.Categories = append(response.Categories, apiTrafficCategory{
			Direction: string(category.Direction), Category: category.Category, apiTrafficTotals: newAPITrafficTotals(category.Totals),
		})
	}
	for _, client := range report.Clients {
		response.Clients = append(response.Clients, apiTrafficClient{Client: client.Client, apiTrafficTotals: newAPITrafficTotals(client.Totals)})
	}
	s.writeJSON(w, response)
}
