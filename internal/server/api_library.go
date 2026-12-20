package server

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/storage"
	"github.com/rlommers/castdock/internal/syndication"
)

const (
	apiFeedPageSize    = 100
	apiRecentPageSize  = 50
	apiArchivePageSize = 100
	apiSearchPageSize  = 50
	// apiMaxSearchRunes bounds the user-supplied LIKE pattern.
	apiMaxSearchRunes = 200
)

type apiFeedResponse struct {
	ID                   int64      `json:"id"`
	URL                  string     `json:"url"`
	Title                string     `json:"title"`
	Description          string     `json:"description"`
	SiteURL              string     `json:"siteUrl,omitempty"`
	ImageURL             string     `json:"imageUrl,omitempty"`
	LastChecked          *time.Time `json:"lastChecked,omitempty"`
	LastSuccess          *time.Time `json:"lastSuccess,omitempty"`
	LastEpisodePublished *time.Time `json:"lastEpisodePublished,omitempty"`
	LastError            string     `json:"lastError,omitempty"`
	EpisodeCount         int        `json:"episodeCount"`
	PlaybackSpeed        float64    `json:"playbackSpeed"`
	CreatedAt            time.Time  `json:"createdAt"`
	UpdatedAt            time.Time  `json:"updatedAt"`
}

type apiEpisodePageResponse struct {
	Items       []apiEpisodeResponse `json:"items"`
	Page        int                  `json:"page"`
	HasPrevious bool                 `json:"hasPrevious"`
	HasNext     bool                 `json:"hasNext"`
}

type apiFeedDetailResponse struct {
	Feed apiFeedResponse `json:"feed"`
	apiEpisodePageResponse
}

type apiErrorResponse struct {
	Error struct {
		Code    string `json:"code"`
		Message string `json:"message"`
	} `json:"error"`
}

func newAPIFeed(feed podcast.Feed) apiFeedResponse {
	return apiFeedResponse{
		ID: feed.ID, URL: feed.URL, Title: feed.Title, Description: feed.Description,
		SiteURL: feed.SiteURL, ImageURL: feed.ImageURL, LastChecked: feed.LastChecked,
		LastSuccess: feed.LastSuccess, LastEpisodePublished: feed.LastEpisodePublished,
		LastError: feed.LastError, EpisodeCount: feed.EpisodeCount,
		PlaybackSpeed: feed.PlaybackSpeed, CreatedAt: feed.CreatedAt, UpdatedAt: feed.UpdatedAt,
	}
}

func newAPIFeeds(feeds []podcast.Feed) []apiFeedResponse {
	result := make([]apiFeedResponse, 0, len(feeds))
	for _, feed := range feeds {
		result = append(result, newAPIFeed(feed))
	}
	return result
}

func (s *Server) apiFeeds(w http.ResponseWriter, r *http.Request) {
	feeds, err := s.repository.ListFeeds(r.Context())
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	s.writeJSON(w, struct {
		Items       []apiFeedResponse `json:"items"`
		Page        int               `json:"page"`
		HasPrevious bool              `json:"hasPrevious"`
		HasNext     bool              `json:"hasNext"`
	}{Items: newAPIFeeds(feeds), Page: 1, HasPrevious: false, HasNext: false})
}

func (s *Server) apiSubscribeFeed(w http.ResponseWriter, r *http.Request) {
	if s.syndication == nil {
		s.apiInternalError(w, r, errors.New("syndication service is unavailable"))
		return
	}
	var request struct {
		URL string `json:"url"`
	}
	decoder := json.NewDecoder(io.LimitReader(r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil || strings.TrimSpace(request.URL) == "" {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_request", "Provide a feed URL.")
		return
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_request", "Provide one JSON request object.")
		return
	}

	ctx, cancel := s.untilShutdown(r.Context())
	defer cancel()
	feed, created, err := s.syndication.Subscribe(ctx, request.URL)
	if err != nil && !created {
		if errors.Is(err, syndication.ErrUnsafeURL) {
			s.writeAPIError(w, http.StatusBadRequest, "invalid_feed_url", "Use a valid HTTP or HTTPS feed URL without credentials.")
			return
		}
		s.logger.Warn("API feed subscription failed", "error", err)
		s.writeAPIError(w, http.StatusBadGateway, "subscription_failed", "The subscription could not be added.")
		return
	}

	status := http.StatusOK
	outcome := "existing"
	refreshError := ""
	if created {
		status = http.StatusCreated
		outcome = "created"
	}
	if err != nil {
		outcome = "created_with_refresh_error"
		refreshError = "Subscribed, but the first refresh failed. Try refreshing this subscription again."
	}
	s.writeJSONStatus(w, status, struct {
		Outcome      string          `json:"outcome"`
		Feed         apiFeedResponse `json:"feed"`
		RefreshError string          `json:"refreshError,omitempty"`
	}{Outcome: outcome, Feed: newAPIFeed(feed), RefreshError: refreshError})
}

func (s *Server) apiFeedDetail(w http.ResponseWriter, r *http.Request) {
	id, ok := apiPathID(s, w, r, "feed_not_found", "Subscription not found.")
	if !ok {
		return
	}
	feed, err := s.repository.Feed(r.Context(), id)
	if errors.Is(err, storage.ErrNotFound) {
		s.writeAPIError(w, http.StatusNotFound, "feed_not_found", "Subscription not found.")
		return
	}
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	page, ok := s.apiQueryPage(w, r)
	if !ok {
		return
	}
	episodes, err := s.repository.EpisodesForFeed(r.Context(), id, apiFeedPageSize, (page-1)*apiFeedPageSize)
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	s.writeJSON(w, apiFeedDetailResponse{
		Feed: newAPIFeed(feed),
		apiEpisodePageResponse: apiEpisodePageResponse{
			Items: apiEpisodes(episodes), Page: page, HasPrevious: page > 1,
			HasNext: page*apiFeedPageSize < feed.EpisodeCount,
		},
	})
}

// apiUnsubscribeFeed removes a subscription with its episodes, playback state
// and chapters. Clients drop their own cached media for the feed afterwards.
func (s *Server) apiUnsubscribeFeed(w http.ResponseWriter, r *http.Request) {
	id, ok := apiPathID(s, w, r, "feed_not_found", "Subscription not found.")
	if !ok {
		return
	}
	if err := s.repository.DeleteFeed(r.Context(), id); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			s.writeAPIError(w, http.StatusNotFound, "feed_not_found", "Subscription not found.")
			return
		}
		s.apiInternalError(w, r, err)
		return
	}
	s.logger.Info("subscription removed", "feed_id", id)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) apiRefreshAllFeeds(w http.ResponseWriter, r *http.Request) {
	if s.syndication == nil {
		s.apiInternalError(w, r, errors.New("syndication service is unavailable"))
		return
	}
	s.writeJSONStatus(w, http.StatusAccepted, struct {
		Started bool `json:"started"`
	}{Started: s.syndication.StartRefreshAll()})
}

func (s *Server) apiRefreshFeed(w http.ResponseWriter, r *http.Request) {
	if s.syndication == nil {
		s.apiInternalError(w, r, errors.New("syndication service is unavailable"))
		return
	}
	id, ok := apiPathID(s, w, r, "feed_not_found", "Subscription not found.")
	if !ok {
		return
	}
	ctx, cancel := s.untilShutdown(r.Context())
	defer cancel()
	if err := s.syndication.Refresh(ctx, id); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			s.writeAPIError(w, http.StatusNotFound, "feed_not_found", "Subscription not found.")
			return
		}
		s.writeAPIError(w, http.StatusBadGateway, "feed_refresh_failed", "The subscription could not be refreshed.")
		return
	}
	s.writeJSON(w, struct {
		Refreshed bool `json:"refreshed"`
	}{Refreshed: true})
}

func (s *Server) apiRecentEpisodes(w http.ResponseWriter, r *http.Request) {
	page, ok := s.apiQueryPage(w, r)
	if !ok {
		return
	}
	search := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(search) > apiMaxSearchRunes {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_search", fmt.Sprintf("Search must contain at most %d characters.", apiMaxSearchRunes))
		return
	}
	episodes, err := s.repository.RecentEpisodes(r.Context(), search, apiRecentPageSize+1, (page-1)*apiRecentPageSize)
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	s.writeEpisodePage(w, episodes, page, apiRecentPageSize)
}

func (s *Server) apiArchivedEpisodes(w http.ResponseWriter, r *http.Request) {
	page, ok := s.apiQueryPage(w, r)
	if !ok {
		return
	}
	search := strings.TrimSpace(r.URL.Query().Get("q"))
	if utf8.RuneCountInString(search) > apiMaxSearchRunes {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_search", fmt.Sprintf("Search must contain at most %d characters.", apiMaxSearchRunes))
		return
	}
	episodes, err := s.repository.EpisodesByState(
		r.Context(), podcast.EpisodeStateArchived, search,
		apiArchivePageSize+1, (page-1)*apiArchivePageSize,
	)
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	s.writeEpisodePage(w, episodes, page, apiArchivePageSize)
}

func (s *Server) apiSearchEpisodes(w http.ResponseWriter, r *http.Request) {
	page, ok := s.apiQueryPage(w, r)
	if !ok {
		return
	}
	search := strings.TrimSpace(r.URL.Query().Get("q"))
	if search == "" || utf8.RuneCountInString(search) > apiMaxSearchRunes {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_search", fmt.Sprintf("Search must contain 1 to %d characters.", apiMaxSearchRunes))
		return
	}
	episodes, err := s.repository.SearchEpisodes(r.Context(), search, apiSearchPageSize+1, (page-1)*apiSearchPageSize)
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	s.writeEpisodePage(w, episodes, page, apiSearchPageSize)
}

func (s *Server) writeEpisodePage(w http.ResponseWriter, episodes []podcast.Episode, page, pageSize int) {
	hasNext := len(episodes) > pageSize
	if hasNext {
		episodes = episodes[:pageSize]
	}
	s.writeJSON(w, apiEpisodePageResponse{
		Items: apiEpisodes(episodes), Page: page, HasPrevious: page > 1, HasNext: hasNext,
	})
}

func (s *Server) apiImportOPML(w http.ResponseWriter, r *http.Request) {
	if s.syndication == nil {
		s.apiInternalError(w, r, errors.New("syndication service is unavailable"))
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, s.maxOPMLBytes+(1<<20))
	if err := r.ParseMultipartForm(s.maxOPMLBytes); err != nil {
		var maxBytesError *http.MaxBytesError
		if errors.As(err, &maxBytesError) {
			s.writeAPIError(w, http.StatusRequestEntityTooLarge, "opml_too_large", "The OPML upload exceeds the configured size limit.")
			return
		}
		s.writeAPIError(w, http.StatusBadRequest, "invalid_opml_upload", "Upload an OPML file using the opml form field.")
		return
	}
	file, _, err := r.FormFile("opml")
	if err != nil {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_opml_upload", "Choose an OPML file to import.")
		return
	}
	defer file.Close()
	contents, err := io.ReadAll(io.LimitReader(file, s.maxOPMLBytes+1))
	if err != nil {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_opml_upload", "The OPML file could not be read.")
		return
	}
	if int64(len(contents)) > s.maxOPMLBytes {
		s.writeAPIError(w, http.StatusRequestEntityTooLarge, "opml_too_large", "The OPML file exceeds the configured size limit.")
		return
	}
	urls, err := syndication.ParseOPML(bytes.NewReader(contents))
	if err != nil {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_opml", "The uploaded file is not valid OPML with feed subscriptions.")
		return
	}
	if len(urls) > s.maxOPMLFeeds {
		s.writeAPIError(w, http.StatusBadRequest, "opml_feed_limit_exceeded", fmt.Sprintf("The OPML file contains too many feeds; the configured limit is %d.", s.maxOPMLFeeds))
		return
	}
	progress, err := s.syndication.StartImport(urls)
	switch {
	case errors.Is(err, syndication.ErrImportInProgress):
		s.writeAPIError(w, http.StatusConflict, "import_in_progress", "Another OPML import is still running. Wait for it to finish before importing again.")
		return
	case errors.Is(err, syndication.ErrShuttingDown):
		s.writeAPIError(w, http.StatusServiceUnavailable, "service_shutting_down", "CastDock is shutting down. Try the import again after it restarts.")
		return
	case err != nil:
		s.apiInternalError(w, r, err)
		return
	}
	s.writeJSONStatus(w, http.StatusAccepted, newAPIImport(progress))
}

func (s *Server) apiImportStatus(w http.ResponseWriter, r *http.Request) {
	if s.syndication == nil {
		s.apiInternalError(w, r, errors.New("syndication service is unavailable"))
		return
	}
	response := apiImportStatusResponse{}
	if progress, ok := s.syndication.ImportStatus(); ok {
		job := newAPIImport(progress)
		response.Job = &job
	}
	s.writeJSON(w, response)
}

type apiImportFailure struct {
	URL     string `json:"url"`
	Message string `json:"message"`
}

type apiImport struct {
	ID              string             `json:"id"`
	State           string             `json:"state"`
	Total           int                `json:"total"`
	Processed       int                `json:"processed"`
	Imported        int                `json:"imported"`
	Skipped         int                `json:"skipped"`
	Refreshed       int                `json:"refreshed"`
	Failed          int                `json:"failed"`
	Canceled        int                `json:"canceled"`
	Failures        []apiImportFailure `json:"failures"`
	FailuresOmitted int                `json:"failuresOmitted"`
	StartedAt       time.Time          `json:"startedAt"`
	FinishedAt      *time.Time         `json:"finishedAt,omitempty"`
}

type apiImportStatusResponse struct {
	Job *apiImport `json:"job,omitempty"`
}

func newAPIImport(progress syndication.ImportProgress) apiImport {
	failures := make([]apiImportFailure, 0, len(progress.Failures))
	for _, failure := range progress.Failures {
		failures = append(failures, apiImportFailure{URL: failure.URL, Message: failure.Message})
	}
	return apiImport{
		ID: progress.ID, State: string(progress.State), Total: progress.Total, Processed: progress.Processed,
		Imported: progress.Imported, Skipped: progress.Skipped, Refreshed: progress.Refreshed,
		Failed: progress.Failed, Canceled: progress.Canceled, Failures: failures,
		FailuresOmitted: progress.FailuresOmitted, StartedAt: progress.StartedAt, FinishedAt: progress.FinishedAt,
	}
}

func (s *Server) apiExportOPML(w http.ResponseWriter, r *http.Request) {
	feeds, err := s.repository.ListFeeds(r.Context())
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	contents, err := syndication.ExportOPML(feeds)
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	w.Header().Set("Content-Type", "text/x-opml; charset=utf-8")
	w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="castdock-subscriptions-%s.opml"`, time.Now().Format("2006-01-02")))
	_, _ = w.Write(contents)
}

func (s *Server) apiQueryPage(w http.ResponseWriter, r *http.Request) (int, bool) {
	page, ok := queryPageValue(r)
	if !ok {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_page", "Page must be a positive integer.")
		return 0, false
	}
	return page, true
}

func queryPageValue(r *http.Request) (int, bool) {
	page := 1
	if raw := r.URL.Query().Get("page"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > math.MaxInt/apiArchivePageSize {
			return 0, false
		}
		page = parsed
	}
	return page, true
}

func apiPathID(s *Server, w http.ResponseWriter, r *http.Request, code, message string) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || id <= 0 {
		s.writeAPIError(w, http.StatusNotFound, code, message)
		return 0, false
	}
	return id, true
}

func isLibraryAPIPath(path string) bool {
	if path == "/api/feeds" || path == "/api/feeds/refresh" || path == "/api/episodes/recent" || path == "/api/episodes/archive" || path == "/api/episodes/search" || path == "/api/library/import" || path == "/api/library/export.opml" {
		return true
	}
	if !strings.HasPrefix(path, "/api/feeds/") {
		return false
	}
	return !strings.HasSuffix(path, "/playback-options")
}

func (s *Server) writeAPIError(w http.ResponseWriter, status int, code, message string) {
	response := apiErrorResponse{}
	response.Error.Code = code
	response.Error.Message = message
	s.writeJSONStatus(w, status, response)
}

func (s *Server) writeJSONStatus(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(value); err != nil {
		s.logger.Error("write JSON response", "error", err)
	}
}

func (s *Server) apiInternalError(w http.ResponseWriter, r *http.Request, err error) {
	s.logger.Error("API request failed", "method", r.Method, "path", r.URL.Path, "error", err)
	s.writeAPIError(w, http.StatusInternalServerError, "internal_error", "The request could not be completed.")
}
