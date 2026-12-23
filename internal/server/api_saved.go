package server

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/rlommers/castdock/internal/podcast"
	"github.com/rlommers/castdock/internal/storage"
	"github.com/rlommers/castdock/internal/syndication"
)

type apiSavedPodcast struct {
	ID          int64     `json:"id"`
	FeedURL     string    `json:"feedUrl"`
	Title       string    `json:"title"`
	Author      string    `json:"author"`
	ArtworkURL  string    `json:"artworkUrl,omitempty"`
	Description string    `json:"description"`
	SavedAt     time.Time `json:"savedAt"`
}

type apiSavedPodcastList struct {
	Items []apiSavedPodcast `json:"items"`
}

type apiSavePodcastRequest struct {
	FeedURL     string `json:"feedUrl"`
	Title       string `json:"title"`
	Author      string `json:"author"`
	ArtworkURL  string `json:"artworkUrl"`
	Description string `json:"description"`
}

func newAPISavedPodcast(saved podcast.SavedPodcast) apiSavedPodcast {
	return apiSavedPodcast{
		ID: saved.ID, FeedURL: saved.FeedURL, Title: saved.Title, Author: saved.Author,
		ArtworkURL: saved.ArtworkURL, Description: saved.Description, SavedAt: saved.SavedAt,
	}
}

func (s *Server) apiSavedPodcasts(w http.ResponseWriter, r *http.Request) {
	saved, err := s.repository.ListSavedPodcasts(r.Context())
	if err != nil {
		s.apiInternalError(w, r, err)
		return
	}
	items := make([]apiSavedPodcast, len(saved))
	for index, item := range saved {
		items[index] = newAPISavedPodcast(item)
	}
	s.writeJSON(w, apiSavedPodcastList{Items: items})
}

// apiSavePodcast puts a podcast on the saved-for-later list. It stores what
// the client sent and fetches nothing: the feed is first read when the
// listener subscribes, through POST /api/feeds. The feed URL is never logged.
func (s *Server) apiSavePodcast(w http.ResponseWriter, r *http.Request) {
	var request apiSavePodcastRequest
	decoder := json.NewDecoder(io.LimitReader(r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&request); err != nil || strings.TrimSpace(request.FeedURL) == "" {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_request", "Provide the podcast’s feed URL.")
		return
	}
	if err := decoder.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_request", "Provide one JSON request object.")
		return
	}
	feedURL, err := syndication.NormalizeURL(request.FeedURL)
	if err != nil {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_feed_url", "Use a valid HTTP or HTTPS feed URL without credentials.")
		return
	}
	// Artwork is optional decoration, so an address that is not allowed is left out.
	artworkURL, err := syndication.NormalizeURL(request.ArtworkURL)
	if err != nil {
		artworkURL = ""
	}
	candidate, err := podcast.NewSavedPodcast(podcast.SavedPodcast{
		FeedURL: feedURL, Title: request.Title, Author: request.Author,
		ArtworkURL: artworkURL, Description: request.Description,
	})
	if err != nil {
		s.writeAPIError(w, http.StatusBadRequest, "invalid_feed_url", "Use a valid HTTP or HTTPS feed URL without credentials.")
		return
	}
	saved, created, err := s.repository.SavePodcast(r.Context(), candidate)
	switch {
	case errors.Is(err, podcast.ErrAlreadySubscribed):
		s.writeAPIError(w, http.StatusConflict, "already_subscribed", "This podcast is already in your library.")
		return
	case errors.Is(err, podcast.ErrSavedListFull):
		s.writeAPIError(w, http.StatusConflict, "saved_list_full", "The saved list has reached its limit of "+strconv.Itoa(podcast.MaxSavedPodcasts)+" podcasts. Remove one to save another.")
		return
	case err != nil:
		s.apiInternalError(w, r, err)
		return
	}
	status := http.StatusOK
	if created {
		status = http.StatusCreated
		s.logger.Info("podcast saved for later", "saved_id", saved.ID)
	}
	s.writeJSONStatus(w, status, newAPISavedPodcast(saved))
}

func (s *Server) apiRemoveSavedPodcast(w http.ResponseWriter, r *http.Request) {
	id, ok := apiPathID(s, w, r, "saved_podcast_not_found", "Saved podcast not found.")
	if !ok {
		return
	}
	if err := s.repository.DeleteSavedPodcast(r.Context(), id); err != nil {
		if errors.Is(err, storage.ErrNotFound) {
			s.writeAPIError(w, http.StatusNotFound, "saved_podcast_not_found", "Saved podcast not found.")
			return
		}
		s.apiInternalError(w, r, err)
		return
	}
	s.logger.Info("saved podcast removed", "saved_id", id)
	w.WriteHeader(http.StatusNoContent)
}
