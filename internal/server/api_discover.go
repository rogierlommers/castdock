package server

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/rlommers/castdock/internal/discovery"
)

type apiDiscoverInfo struct {
	Enabled      bool                    `json:"enabled"`
	Provider     string                  `json:"provider,omitempty"`
	Capabilities apiDiscoverCapabilities `json:"capabilities"`
}

type apiDiscoverCapabilities struct {
	Search         bool `json:"search"`
	Trending       bool `json:"trending"`
	Categories     bool `json:"categories"`
	CountryFilter  bool `json:"countryFilter"`
	LanguageFilter bool `json:"languageFilter"`
}

type apiDirectoryPodcast struct {
	Title        string     `json:"title"`
	Author       string     `json:"author"`
	FeedURL      string     `json:"feedUrl"`
	ArtworkURL   string     `json:"artworkUrl,omitempty"`
	Description  string     `json:"description"`
	Language     string     `json:"language,omitempty"`
	Categories   []string   `json:"categories"`
	EpisodeCount *int       `json:"episodeCount,omitempty"`
	LastUpdated  *time.Time `json:"lastUpdated,omitempty"`
	Subscribed   bool       `json:"subscribed"`
	// SavedID is the show's entry in the saved-for-later list, if it has one.
	SavedID int64 `json:"savedId,omitempty"`
}

type apiDirectoryPodcastList struct {
	Items []apiDirectoryPodcast `json:"items"`
}

type apiDirectoryCategory struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type apiDirectoryCategoryList struct {
	Items []apiDirectoryCategory `json:"items"`
}

func (s *Server) apiDiscover(w http.ResponseWriter, _ *http.Request) {
	info := s.discovery.Info()
	s.writeJSON(w, apiDiscoverInfo{
		Enabled: info.Enabled, Provider: info.Provider,
		Capabilities: apiDiscoverCapabilities{
			Search: info.Capabilities.Search, Trending: info.Capabilities.Trending,
			Categories: info.Capabilities.Categories, CountryFilter: info.Capabilities.CountryFilter,
			LanguageFilter: info.Capabilities.LanguageFilter,
		},
	})
}

func (s *Server) apiDiscoverSearch(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	limit, ok := s.discoverLimit(w, query.Get("limit"))
	if !ok {
		return
	}
	results, err := s.discovery.Search(r.Context(), discovery.SearchQuery{
		Term: query.Get("q"), Country: query.Get("country"), Language: query.Get("lang"), Limit: limit,
	})
	if err != nil {
		s.writeDiscoverError(w, r, err)
		return
	}
	s.writeJSON(w, apiDirectoryPodcastList{Items: apiDirectoryPodcasts(results)})
}

func (s *Server) apiDiscoverTrending(w http.ResponseWriter, r *http.Request) {
	query := r.URL.Query()
	limit, ok := s.discoverLimit(w, query.Get("limit"))
	if !ok {
		return
	}
	results, err := s.discovery.Trending(r.Context(), discovery.TrendingQuery{
		Category: query.Get("category"), Country: query.Get("country"), Language: query.Get("lang"), Limit: limit,
	})
	if err != nil {
		s.writeDiscoverError(w, r, err)
		return
	}
	s.writeJSON(w, apiDirectoryPodcastList{Items: apiDirectoryPodcasts(results)})
}

func (s *Server) apiDiscoverCategories(w http.ResponseWriter, r *http.Request) {
	categories, err := s.discovery.Categories(r.Context())
	if err != nil {
		s.writeDiscoverError(w, r, err)
		return
	}
	items := make([]apiDirectoryCategory, len(categories))
	for index, category := range categories {
		items[index] = apiDirectoryCategory{ID: category.ID, Name: category.Name}
	}
	s.writeJSON(w, apiDirectoryCategoryList{Items: items})
}

type apiDirectoryPreview struct {
	Title          string                       `json:"title"`
	Description    string                       `json:"description"`
	SiteURL        string                       `json:"siteUrl,omitempty"`
	EpisodeCount   int                          `json:"episodeCount"`
	LastPublished  *time.Time                   `json:"lastPublished,omitempty"`
	LatestEpisodes []apiDirectoryPreviewEpisode `json:"latestEpisodes"`
	Subscribed     bool                         `json:"subscribed"`
}

type apiDirectoryPreviewEpisode struct {
	Title           string     `json:"title"`
	PublishedAt     *time.Time `json:"publishedAt,omitempty"`
	DurationSeconds int        `json:"durationSeconds,omitempty"`
}

func (s *Server) apiDiscoverPreview(w http.ResponseWriter, r *http.Request) {
	preview, err := s.discovery.Preview(r.Context(), r.URL.Query().Get("url"))
	if err != nil {
		s.writeDiscoverError(w, r, err)
		return
	}
	response := apiDirectoryPreview{
		Title: preview.Title, Description: preview.Description, SiteURL: preview.SiteURL,
		EpisodeCount: preview.EpisodeCount, LastPublished: optionalTime(preview.LastPublished),
		LatestEpisodes: make([]apiDirectoryPreviewEpisode, len(preview.LatestEpisodes)), Subscribed: preview.Subscribed,
	}
	for index, episode := range preview.LatestEpisodes {
		response.LatestEpisodes[index] = apiDirectoryPreviewEpisode{
			Title: episode.Title, PublishedAt: optionalTime(episode.PublishedAt), DurationSeconds: episode.DurationSeconds,
		}
	}
	s.writeJSON(w, response)
}

func optionalTime(value time.Time) *time.Time {
	if value.IsZero() {
		return nil
	}
	return &value
}

func (s *Server) discoverLimit(w http.ResponseWriter, raw string) (int, bool) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return 0, true
	}
	limit, err := strconv.Atoi(raw)
	if err != nil || limit < 1 || limit > discovery.MaxLimit {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_query", "Limit must be a whole number from 1 to "+strconv.Itoa(discovery.MaxLimit)+".")
		return 0, false
	}
	return limit, true
}

func (s *Server) writeDiscoverError(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, context.Canceled):
		// The client went away (the web aborts a search on every keystroke):
		// there is nobody to answer and nothing to report as a failure.
		return
	case errors.Is(err, discovery.ErrInvalidQuery):
		s.writeAPIError(w, http.StatusBadRequest, "invalid_query", discoverQueryMessage(err))
	case errors.Is(err, discovery.ErrDisabled):
		s.writeAPIError(w, http.StatusServiceUnavailable, "discovery_disabled", "Podcast discovery is turned off on this server.")
	case errors.Is(err, discovery.ErrUnsupported):
		s.writeAPIError(w, http.StatusNotFound, "not_supported", "The podcast directory does not support this.")
	case errors.Is(err, discovery.ErrUnavailable):
		s.writeAPIError(w, http.StatusServiceUnavailable, "directory_unavailable", "The podcast directory is busy. Try again in a minute.")
	case errors.Is(err, discovery.ErrPreviewFailed):
		s.writeAPIError(w, http.StatusBadGateway, "feed_unavailable", "The podcast’s feed couldn’t be loaded right now.")
	case errors.Is(err, discovery.ErrUpstream):
		s.writeAPIError(w, http.StatusBadGateway, "directory_error", "The podcast directory returned an unexpected response.")
	default:
		s.apiInternalError(w, r, err)
	}
}

// discoverQueryMessage turns "invalid discovery query: detail" into "Detail."
func discoverQueryMessage(err error) string {
	_, detail, found := strings.Cut(err.Error(), discovery.ErrInvalidQuery.Error()+": ")
	if !found || detail == "" {
		return "The search query is not valid."
	}
	return strings.ToUpper(detail[:1]) + detail[1:] + "."
}

func apiDirectoryPodcasts(results []discovery.Result) []apiDirectoryPodcast {
	items := make([]apiDirectoryPodcast, len(results))
	for index, result := range results {
		item := apiDirectoryPodcast{
			Title: result.Title, Author: result.Author, FeedURL: result.FeedURL, ArtworkURL: result.ArtworkURL,
			Description: result.Description, Language: result.Language, Categories: result.Categories,
			Subscribed: result.Subscribed, SavedID: result.SavedID,
		}
		if item.Categories == nil {
			item.Categories = []string{}
		}
		if result.EpisodeCount > 0 {
			count := result.EpisodeCount
			item.EpisodeCount = &count
		}
		if !result.LastUpdated.IsZero() {
			updated := result.LastUpdated
			item.LastUpdated = &updated
		}
		items[index] = item
	}
	return items
}
